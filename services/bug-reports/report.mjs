/**
 * What a bug report may hold. Exactly these fields, plain text only: a report
 * that has anything else is refused whole, never trimmed to fit, so what is
 * stored is byte for byte what its sender saw before pressing Send.
 */
export const FORMAT = 1;
/** Most bytes of one report. */
export const MAX_BYTES = 8 * 1024;
/** Most characters of each text, and whether it may be left empty. */
export const TEXTS = {
  title: { max: 120, required: true },
  asked: { max: 1000, required: false },
  happened: { max: 2000, required: true },
  expected: { max: 1000, required: false },
  error: { max: 1500, required: false },
};

const RECEIPT = /^r_[A-Za-z0-9_-]{22}$/;
const INSTALL_KEY = /^[A-Za-z0-9_-]{43}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const WORD = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const FIELDS = ['format', 'receipt', ...Object.keys(TEXTS), 'version', 'platform', 'install'];

// Control characters, and the invisible ones that reorder or hide text.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
// Markup that loads or runs something, and files packed into text. A bare tag
// name such as <div> stays allowed, because BawtHub's own errors contain them.
const ACTIVE = /<\s*\/?\s*(?:script|iframe|img|svg|style|link|object|embed|form|meta|base|video|audio)[\s/>]|<[a-z][^>]*\s(?:on[a-z]+|href|src|style)\s*=|;base64,/i;

export const receiptValid = (value) => typeof value === 'string' && RECEIPT.test(value);
export const installKeyValid = (value) => typeof value === 'string' && INSTALL_KEY.test(value);

export function textProblem(name, value) {
  const { max, required } = TEXTS[name];
  if (typeof value !== 'string') return 'missing';
  if (required && !value.trim()) return 'missing';
  if (value.length > max) return 'too_long';
  if (HIDDEN.test(value)) return 'hidden_characters';
  if (ACTIVE.test(value)) return 'markup';
  return null;
}

/**
 * The report in a request's text, or which field is wrong and why. JSON can say
 * more than its parsed value shows (a field given twice, odd spacing), and the
 * text is what gets stored, so it must be written the one way the sender's
 * popup shows it: `JSON.stringify(report, null, 2)`.
 */
export function readReport(text) {
  let body = null;
  try { body = JSON.parse(text); } catch { /* checkReport refuses null */ }
  const checked = checkReport(body);
  return checked.report && JSON.stringify(body, null, 2) !== text ? { field: null, problem: 'not_as_shown' } : checked;
}

/** The report, or which field is wrong and why. */
export function checkReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { field: null, problem: 'not_a_report' };
  const extra = Object.keys(body).find((key) => !FIELDS.includes(key));
  if (extra !== undefined) return { field: null, problem: 'unknown_field' };
  if (body.format !== FORMAT) return { field: 'format', problem: 'unknown_format' };
  if (!receiptValid(body.receipt)) return { field: 'receipt', problem: 'invalid' };
  for (const name of Object.keys(TEXTS)) {
    const problem = textProblem(name, body[name]);
    if (problem) return { field: name, problem };
  }
  if (typeof body.version !== 'string' || !VERSION.test(body.version)) return { field: 'version', problem: 'invalid' };
  for (const name of ['platform', 'install']) {
    if (typeof body[name] !== 'string' || !WORD.test(body[name])) return { field: name, problem: 'invalid' };
  }
  return { report: body };
}
