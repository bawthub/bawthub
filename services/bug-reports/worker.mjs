/**
 * Takes the bug reports people choose to send about BawtHub (TASK-4919), and
 * holds each one until the install that reviews them collects it. That install
 * calls here; nothing calls it.
 *
 * Nobody signs in to send. The key an install sends is random and proves
 * nothing about who it is, so everything that arrives is a stranger's text:
 * it is stored as it came, and never opened, followed or acted on here.
 * It writes no logs. What it keeps and for how long is in README.md, and
 * docs/PRIVACY.md says the same: change neither without the other.
 */
import { adminAuthorized, clientNetwork, readJson, readText, reply, retryAfter } from '../shared/http.mjs';
import { MAX_BYTES, installKeyValid, readReport, receiptValid } from './report.mjs';

const DAY = 24 * 60 * 60_000;
export const LIMITS = {
  perInstallPerDay: 5,
  perNetworkPerDay: 10,
  perDay: 200,
  waiting: 2000,
};
export const KEEP = {
  /** A report's text, if nobody collects it. */
  text: 30 * DAY,
  /** The scrambled network address, for limits and blocking. */
  network: 30 * DAY,
  /** The receipt and its state, so the sender can still ask. */
  receipt: 365 * DAY,
};
const STATES = new Set(['received', 'reproduced', 'planned', 'fixed', 'closed']);
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const MARK = /^[a-f0-9]{32}$/;
const BATCH = 50;

export default {
  async fetch(request, env) {
    const target = route(request);
    if (!target) return reply(404, { error: 'not_found' });
    const network = clientNetwork(request.headers.get('CF-Connecting-IP'));
    const limiter = target.action === 'send' ? env.SEND_LIMIT : env.READ_LIMIT;
    if (!network || !limiter || !env.REPORTS) return reply(503, { error: 'service_unavailable' });
    if (!(await limiter.limit({ key: network })).success) return retryAfter(0, 60_000);

    // A wrong or missing token looks like a route that doesn't exist.
    if (target.admin && !(await adminAuthorized(request, env.ADMIN_TOKEN))) return reply(404, { error: 'not_found' });
    const install = request.headers.get('X-BawtHub-Install');
    if (!target.admin && !installKeyValid(install)) return reply(400, { error: 'invalid_request' });

    // Everything about the request is checked here, so the store is only ever
    // handed the few values it uses, and never the address of an admin call.
    const call = { action: target.action, receipt: target.receipt, after: target.after };
    if (!target.admin) Object.assign(call, { install, network });
    if (target.action === 'send') {
      const text = await readText(request, MAX_BYTES);
      const { report, field, problem } = readReport(text);
      if (!report) return reply(400, { error: 'invalid_report', field, problem });
      Object.assign(call, { text, receipt: report.receipt });
    } else if (target.body) {
      call.body = await readJson(request);
      if (!call.body) return reply(400, { error: 'invalid_request' });
    }
    try {
      return await env.REPORTS.get(env.REPORTS.idFromName('v1'))
        .fetch('https://reports/', { method: 'POST', body: JSON.stringify(call) });
    } catch {
      return reply(503, { error: 'service_unavailable' });
    }
  },
};

const ADMIN = {
  'GET /v1/admin/status': { action: 'status' },
  'PUT /v1/admin/open': { action: 'open', body: true },
  'POST /v1/admin/collected': { action: 'collected', body: true },
  'PUT /v1/admin/states': { action: 'states', body: true },
  'POST /v1/admin/blocks': { action: 'block', body: true },
  'POST /v1/admin/unblock': { action: 'unblock', body: true },
};

export function route(request) {
  const { pathname, searchParams } = new URL(request.url);
  const { method } = request;
  if (pathname === '/v1/reports' && method === 'POST') return { action: 'send' };
  if (pathname === '/v1/admin/reports' && method === 'GET') {
    const after = Number(searchParams.get('after') ?? 0);
    return Number.isSafeInteger(after) && after >= 0 ? { admin: true, action: 'waiting', after } : null;
  }
  const admin = Object.hasOwn(ADMIN, `${method} ${pathname}`) ? ADMIN[`${method} ${pathname}`] : null;
  if (admin) return { admin: true, ...admin };
  const receipt = /^\/v1\/reports\/([^/]+)$/.exec(pathname)?.[1];
  return method === 'GET' && receiptValid(receipt) ? { action: 'state', receipt } : null;
}

/** One store for every report, so the limits are counted in one place. */
export class BugReports {
  constructor(state) {
    this.storage = state.storage;
    this.sql = state.storage.sql;
    this.clock = Date.now;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS reports (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, receipt TEXT NOT NULL UNIQUE, sender TEXT NOT NULL, network TEXT,
      at INTEGER NOT NULL, text TEXT, state TEXT NOT NULL DEFAULT 'received', fixed_in TEXT)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS reports_at ON reports (at)');
    // What is due to be forgotten is looked up on every call, so it has to be cheap.
    this.sql.exec('CREATE INDEX IF NOT EXISTS reports_text ON reports (at) WHERE text IS NOT NULL');
    this.sql.exec('CREATE INDEX IF NOT EXISTS reports_network ON reports (at) WHERE network IS NOT NULL');
    this.sql.exec('CREATE TABLE IF NOT EXISTS blocked (mark TEXT PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }

  async fetch(request) {
    const call = await request.json();
    if (call.install) {
      // Neither the key nor the address is kept: only marks made with a secret
      // that never leaves this store, so an address can't be guessed back.
      const secret = this.markSecret();
      call.sender = await mark(secret, `install:${call.install}`);
      call.origin = await mark(secret, `network:${call.network}`);
    }
    // From here on nothing waits, so no other request can come in between.
    return this.storage.transactionSync(() => {
      // First, so nothing past its time is ever read, whenever the alarm runs.
      this.tidy(this.clock());
      return this[call.action](call);
    });
  }

  send({ sender, origin, receipt, text }) {
    const now = this.clock();
    if (this.setting('open') !== 'yes') return reply(503, { error: 'closed' });
    if (this.count('blocked WHERE mark IN (?, ?)', sender, origin)) return reply(403, { error: 'blocked' });
    const earlier = this.first('SELECT sender FROM reports WHERE receipt = ?', receipt);
    // The same report again, because its answer got lost on the way.
    if (earlier) return earlier.sender === sender ? reply(200, { ok: true }) : reply(409, { error: 'receipt_taken' });
    const since = now - DAY;
    if (this.count('reports WHERE at > ? AND sender = ?', since, sender) >= LIMITS.perInstallPerDay
      || this.count('reports WHERE at > ? AND network = ?', since, origin) >= LIMITS.perNetworkPerDay) {
      return reply(429, { error: 'daily_limit' });
    }
    if (this.count('reports WHERE at > ?', since) >= LIMITS.perDay
      || this.count('reports WHERE text IS NOT NULL') >= LIMITS.waiting) return reply(503, { error: 'full' });
    this.sql.exec('INSERT INTO reports (receipt, sender, network, at, text) VALUES (?, ?, ?, ?, ?)', receipt, sender, origin, now, text);
    this.setAlarm();
    return reply(201, { ok: true });
  }

  state({ sender, receipt }) {
    const row = this.first('SELECT state, fixed_in FROM reports WHERE receipt = ? AND sender = ?', receipt, sender);
    return row ? reply(200, { state: row.state, fixed_in: row.fixed_in }) : reply(404, { error: 'not_found' });
  }

  status() {
    return reply(200, {
      open: this.setting('open') === 'yes',
      today: this.count('reports WHERE at > ?', this.clock() - DAY),
      waiting: this.count('reports WHERE text IS NOT NULL'),
      limits: LIMITS,
      blocked: this.sql.exec('SELECT mark, kind, at FROM blocked ORDER BY at DESC').toArray(),
    });
  }

  open({ body }) {
    if (typeof body.open !== 'boolean') return reply(400, { error: 'invalid_request' });
    this.set('open', body.open ? 'yes' : 'no');
    return reply(200, { open: body.open });
  }

  waiting({ after }) {
    const reports = this.sql.exec(
      'SELECT seq, receipt, sender, at, text FROM reports WHERE text IS NOT NULL AND seq > ? ORDER BY seq LIMIT ?', after, BATCH,
    ).toArray();
    return reply(200, { reports });
  }

  /** The text goes as soon as the reviewing install says it has it. */
  collected({ body }) {
    const receipts = list(body.receipts, receiptValid);
    if (!receipts) return reply(400, { error: 'invalid_request' });
    for (const receipt of receipts) this.sql.exec('UPDATE reports SET text = NULL WHERE receipt = ?', receipt);
    return reply(200, { ok: true });
  }

  states({ body }) {
    const states = list(body.states, (row) => receiptValid(row?.receipt) && STATES.has(row.state)
      && (row.fixed_in == null || (typeof row.fixed_in === 'string' && VERSION.test(row.fixed_in))));
    if (!states) return reply(400, { error: 'invalid_request' });
    for (const row of states) {
      this.sql.exec('UPDATE reports SET state = ?, fixed_in = ? WHERE receipt = ?', row.state, row.fixed_in ?? null, row.receipt);
    }
    return reply(200, { ok: true });
  }

  /** Blocks whoever sent this report: their key and, while it is still kept, their network. */
  block({ body }) {
    const row = receiptValid(body.receipt) && this.first('SELECT sender, network FROM reports WHERE receipt = ?', body.receipt);
    if (!row) return reply(404, { error: 'not_found' });
    for (const [kind, value] of [['install', row.sender], ['network', row.network]]) {
      if (value) this.sql.exec('INSERT OR IGNORE INTO blocked (mark, kind, at) VALUES (?, ?, ?)', value, kind, this.clock());
    }
    return reply(200, { blocked: [row.sender, row.network].filter(Boolean) });
  }

  unblock({ body }) {
    const marks = list(body.marks, (value) => typeof value === 'string' && MARK.test(value));
    if (!marks) return reply(400, { error: 'invalid_request' });
    for (const value of marks) this.sql.exec('DELETE FROM blocked WHERE mark = ?', value);
    return reply(200, { ok: true });
  }

  async alarm() {
    this.storage.transactionSync(() => this.tidy(this.clock()));
    await this.setAlarm();
  }

  /** For the moment the next thing is due to be forgotten, if there is one. */
  setAlarm() {
    const due = [['text IS NOT NULL', KEEP.text], ['network IS NOT NULL', KEEP.network], ['at IS NOT NULL', KEEP.receipt]]
      .map(([kept, time]) => [this.first(`SELECT MIN(at) AS at FROM reports WHERE ${kept}`).at, time])
      .filter(([at]) => at !== null).map(([at, time]) => Number(at) + time);
    return due.length ? this.storage.setAlarm(Math.min(...due)) : undefined;
  }

  tidy(now) {
    this.sql.exec('DELETE FROM reports WHERE at <= ?', now - KEEP.receipt);
    this.sql.exec('UPDATE reports SET text = NULL WHERE text IS NOT NULL AND at <= ?', now - KEEP.text);
    this.sql.exec('UPDATE reports SET network = NULL WHERE network IS NOT NULL AND at <= ?', now - KEEP.network);
  }

  markSecret() {
    const kept = this.setting('mark_secret');
    if (kept) return kept;
    const made = hex(crypto.getRandomValues(new Uint8Array(32)));
    this.set('mark_secret', made);
    return made;
  }

  first(query, ...values) { return this.sql.exec(query, ...values).toArray()[0] ?? null; }

  count(from, ...values) { return Number(this.first(`SELECT COUNT(*) AS n FROM ${from}`, ...values).n); }

  setting(name) { return this.first('SELECT value FROM settings WHERE name = ?', name)?.value ?? null; }

  set(name, value) {
    this.sql.exec('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', name, value);
  }
}

const list = (value, valid) => (Array.isArray(value) && value.length <= 200 && value.every(valid) ? value : null);

const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');

async function mark(secret, value) {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(value))).subarray(0, 16));
}
