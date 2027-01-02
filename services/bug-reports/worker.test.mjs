import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MAX_BYTES, checkReport } from './report.mjs';
import worker, { BugReports, KEEP, LIMITS } from './worker.mjs';

const DAY = 24 * 60 * 60_000;
const ADMIN = 'a'.repeat(40);
const key = (n) => String(n).padStart(43, 'k');
const receipt = (n) => `r_${String(n).padStart(22, '0')}`;
const report = (n, more = {}) => ({
  format: 1, receipt: receipt(n), title: 'Replies are read twice', asked: 'Read replies aloud.', happened: 'Each was read twice.',
  expected: 'Read once.', error: '', version: '0.1.229', platform: 'linux-x64', install: 'docker', ...more,
});

/** The Worker with a real SQLite behind it, and a clock the test moves. */
function service({ allowed = true } = {}) {
  const db = new DatabaseSync(':memory:');
  const seen = { alarms: [], limited: [] };
  const storage = {
    sql: { exec: (query, ...values) => { const rows = db.prepare(query).all(...values); return { toArray: () => rows }; } },
    transactionSync: (work) => work(),
    setAlarm: async (at) => { seen.alarms.push(at); },
  };
  const store = new BugReports({ storage });
  const time = { now: 1_800_000_000_000 };
  store.clock = () => time.now;
  const limit = (name) => ({ limit: async ({ key: who }) => { seen.limited.push([name, who]); return { success: allowed }; } });
  const env = {
    ADMIN_TOKEN: ADMIN, SEND_LIMIT: limit('send'), READ_LIMIT: limit('read'),
    REPORTS: { idFromName: (name) => name, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) },
  };
  const call = async (method, path, { body, headers = {}, ip = '203.0.113.5', raw } = {}) => {
    const text = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const answer = await worker.fetch(new Request(`https://reports.example${path}`, {
      method, body: text, headers: { 'CF-Connecting-IP': ip, ...(text === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    }), env);
    return { status: answer.status, body: await answer.json() };
  };
  const send = (n, { by = 1, ...rest } = {}) => call('POST', '/v1/reports', { raw: JSON.stringify(report(n), null, 2), headers: { 'X-BawtHub-Install': key(by) }, ...rest });
  const admin = (method, path, body) => call(method, `/v1/admin${path}`, { body, headers: { Authorization: `Bearer ${ADMIN}` } });
  const ask = (n, by = 1) => call('GET', `/v1/reports/${receipt(n)}`, { headers: { 'X-BawtHub-Install': key(by) } });
  const stored = () => JSON.stringify(['reports', 'blocked', 'settings'].map((table) => db.prepare(`SELECT * FROM ${table}`).all()));
  return { call, send, admin, ask, stored, store, time, seen, opened: () => admin('PUT', '/open', { open: true }) };
}

test('it starts closed, and the switch closes it again', async () => {
  const s = service();
  assert.deepEqual(await s.send(1), { status: 503, body: { error: 'closed' } });
  await s.opened();
  assert.equal((await s.send(1)).status, 201);
  await s.admin('PUT', '/open', { open: false });
  assert.equal((await s.send(2)).body.error, 'closed');
  assert.equal((await s.admin('GET', '/status')).body.today, 1);
});

test('a report comes out byte for byte as it went in, and its text goes once collected', async () => {
  const s = service();
  await s.opened();
  const raw = JSON.stringify(report(1, { happened: 'Two lines\nand a “quote” 👍' }), null, 2);
  assert.equal((await s.send(1, { raw })).status, 201);
  const { reports } = (await s.admin('GET', '/reports')).body;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].text, raw);
  assert.deepEqual(Object.keys(reports[0]).sort(), ['at', 'receipt', 'sender', 'seq', 'text']);
  await s.admin('POST', '/collected', { receipts: [receipt(1)] });
  assert.deepEqual((await s.admin('GET', '/reports')).body.reports, []);
  assert.ok(!s.stored().includes('quote'));
  assert.deepEqual((await s.ask(1)).body, { state: 'received', fixed_in: null });
});

test('neither the install key nor the address is kept', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  assert.ok(!s.stored().includes(key(1)));
  assert.ok(!s.stored().includes('203.0.113.5'));
});

test('only the install that sent a report can ask about it', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  await s.admin('PUT', '/states', { states: [{ receipt: receipt(1), state: 'fixed', fixed_in: '0.1.231' }] });
  assert.deepEqual((await s.ask(1)).body, { state: 'fixed', fixed_in: '0.1.231' });
  assert.equal((await s.ask(1, 2)).status, 404);
  assert.equal((await s.send(1, { by: 2 })).status, 409);
});

test('sending again after a lost answer does not make a second report', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  assert.equal((await s.send(1)).status, 200);
  assert.equal((await s.admin('GET', '/status')).body.today, 1);
});

test('one install, one network and everyone together each have a daily limit', async () => {
  const s = service();
  await s.opened();
  let n = 0;
  for (let i = 0; i < LIMITS.perInstallPerDay; i += 1) assert.equal((await s.send(n += 1)).status, 201);
  assert.equal((await s.send(n += 1)).body.error, 'daily_limit');
  // New keys don't get past the network's limit, nor do other addresses in one IPv6 /64.
  const net = (i) => ({ by: 100 + i, ip: `2001:db8:1:2::${i + 1}` });
  for (let i = 0; i < LIMITS.perNetworkPerDay; i += 1) assert.equal((await s.send(n += 1, net(i))).status, 201);
  assert.equal((await s.send(n += 1, net(50))).body.error, 'daily_limit');
  for (let i = LIMITS.perInstallPerDay + LIMITS.perNetworkPerDay; i < LIMITS.perDay; i += 1) {
    assert.equal((await s.send(n += 1, { by: 1000 + i, ip: `198.51.100.${i}` })).status, 201);
  }
  assert.equal((await s.send(n += 1, { by: 9999, ip: '192.0.2.1' })).body.error, 'full');
  s.time.now += DAY + 1;
  assert.equal((await s.send(n += 1)).status, 201);
});

test('it stops taking reports when too many are waiting', async () => {
  const s = service();
  await s.opened();
  for (let i = 0; i < LIMITS.waiting; i += 1) {
    s.store.sql.exec("INSERT INTO reports (receipt, sender, at, text) VALUES (?, 'x', ?, 'x')", `old-${i}`, s.time.now - 2 * DAY);
  }
  assert.equal((await s.send(1)).body.error, 'full');
});

test('blocking a report blocks its key and its network, and can be undone', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  const { blocked } = (await s.admin('POST', '/blocks', { receipt: receipt(1) })).body;
  assert.equal(blocked.length, 2);
  assert.equal((await s.send(2, { ip: '192.0.2.9' })).body.error, 'blocked');
  assert.equal((await s.send(3, { by: 7 })).body.error, 'blocked');
  assert.equal((await s.send(4, { by: 7, ip: '192.0.2.9' })).status, 201);
  assert.equal((await s.admin('GET', '/status')).body.blocked.length, 2);
  await s.admin('POST', '/unblock', { marks: blocked });
  assert.equal((await s.send(5)).status, 201);
});

test('old text, network marks and receipts are forgotten on time, also when nothing new arrives', async () => {
  const s = service();
  await s.opened();
  const first = s.time.now;
  await s.send(1);
  assert.equal(s.seen.alarms.at(-1), first + KEEP.text);
  // A later report doesn't push back what is due for the first one.
  s.time.now += 29 * DAY;
  await s.send(2);
  assert.equal(s.seen.alarms.at(-1), first + KEEP.text);
  s.time.now = first + KEEP.text;
  await s.store.alarm();
  assert.deepEqual({ ...s.store.first('SELECT text, network FROM reports ORDER BY seq') }, { text: null, network: null });
  assert.equal(s.store.count('reports WHERE text IS NOT NULL'), 1);
  assert.equal(s.seen.alarms.at(-1), first + 29 * DAY + KEEP.text);
  s.time.now = first + 29 * DAY + KEEP.receipt;
  const alarms = s.seen.alarms.length;
  await s.store.alarm();
  assert.equal(s.store.count('reports'), 0);
  assert.equal(s.seen.alarms.length, alarms);
});

test('nothing past its time is handed out, even before the alarm has run', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  s.time.now += KEEP.text;
  assert.deepEqual((await s.admin('GET', '/reports')).body.reports, []);
  assert.equal((await s.ask(1)).status, 200);
  s.time.now += KEEP.receipt - KEEP.text;
  assert.equal((await s.ask(1)).status, 404);
});

test('text that says more than its parsed report is refused', async () => {
  const s = service();
  await s.opened();
  const shown = JSON.stringify(report(1), null, 2);
  for (const raw of [
    shown.replace('"title"', '"title": "<script>x</script>",\n  "title"'), shown.replace('"title"', '"t\\u0069tle"'),
    `${shown}\n`, `\ufeff${shown}`, JSON.stringify(report(1)),
  ]) assert.equal((await s.send(1, { raw })).status, 400, raw);
  assert.equal((await s.admin('GET', '/status')).body.today, 0);
  assert.equal((await s.send(1, { raw: shown })).status, 201);
});

test('the operator routes look absent without the right token', async () => {
  const s = service();
  for (const [method, path] of [['GET', '/status'], ['GET', '/reports'], ['PUT', '/open'], ['POST', '/collected'], ['PUT', '/states'], ['POST', '/blocks'], ['POST', '/unblock']]) {
    for (const headers of [{}, { Authorization: `Bearer ${'b'.repeat(40)}` }]) {
      assert.deepEqual(await s.call(method, `/v1/admin${path}`, { headers, ...(method === 'GET' ? {} : { body: {} }) }), { status: 404, body: { error: 'not_found' } });
    }
  }
});

test('malformed operator calls change nothing', async () => {
  const s = service();
  await s.opened();
  await s.send(1);
  for (const [method, path, body] of [
    ['PUT', '/open', { open: 'no' }], ['POST', '/collected', { receipts: 'all' }], ['PUT', '/states', { states: [{ receipt: receipt(1), state: 'gone' }] }],
    ['POST', '/unblock', { marks: ['%'] }], ['POST', '/blocks', { receipt: receipt(9) }],
  ]) assert.ok((await s.admin(method, path, body)).status >= 400, path);
  assert.equal((await s.admin('GET', '/status')).body.waiting, 1);
});

test('anything but the exact fields in plain text is refused, and says which field', () => {
  assert.ok(checkReport(report(1)).report);
  assert.ok(checkReport(report(1, { error: 'Error: <div> cannot appear inside <p>. See https://example.com/a?b=1' })).report);
  for (const [more, problem, field = null] of [
    [{ screenshot: 'x' }, 'unknown_field'], [{ format: 2 }, 'unknown_format', 'format'], [{ receipt: 'r_1' }, 'invalid', 'receipt'],
    [{ title: ' ' }, 'missing', 'title'], [{ title: 'x'.repeat(121) }, 'too_long', 'title'], [{ asked: ['x'] }, 'missing', 'asked'],
    [{ happened: 'a\u202eb' }, 'hidden_characters', 'happened'], [{ happened: 'a\u0000b' }, 'hidden_characters', 'happened'],
    [{ happened: '<img src=x>' }, 'markup', 'happened'], [{ error: '<b onclick=x>' }, 'markup', 'error'], [{ error: 'data:image/png;base64,AAAA' }, 'markup', 'error'],
    [{ version: 'latest please' }, 'invalid', 'version'], [{ platform: 'Linux box' }, 'invalid', 'platform'],
  ]) assert.deepEqual(checkReport(report(1, more)), { field, problem });
});

test('oversized, unreadable and unsigned requests never reach the store', async () => {
  const s = service();
  await s.opened();
  assert.equal((await s.send(1, { raw: ' '.repeat(MAX_BYTES) + JSON.stringify(report(1)) })).status, 400);
  assert.equal((await s.send(1, { raw: '{' })).status, 400);
  assert.equal((await s.call('POST', '/v1/reports', { body: report(1) })).status, 400);
  assert.equal((await s.call('POST', '/v1/reports', { body: report(1), headers: { 'X-BawtHub-Install': key(1), 'Content-Type': 'text/plain' } })).status, 400);
  assert.equal((await s.admin('GET', '/status')).body.today, 0);
});

test('over the rate limit it says try later, before anything else', async () => {
  const s = service({ allowed: false });
  assert.equal((await s.send(1)).status, 429);
  assert.equal((await s.admin('GET', '/status')).status, 429);
  assert.deepEqual(s.seen.limited, [['send', '203.0.113.5'], ['read', '203.0.113.5']]);
});

test('the promise not to log holds in the code and the config', () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
  assert.doesNotMatch(read('worker.mjs') + read('report.mjs') + read('../shared/http.mjs'), /console\./);
  assert.match(read('wrangler.toml'), /\[observability\]\nenabled = false/);
});
