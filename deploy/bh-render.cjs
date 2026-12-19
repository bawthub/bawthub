"use strict";

// Terminal rendering for bh chat (TASK-3522): the look of the old llm-bawt
// `llm` chat (Rich) without any npm dependency, because the CLI-only install
// is just these files and Node. Markdown → styled lines, the bot's reply
// panel, syntax-highlighted code, tables and the tool-activity badges.

const ESC = "\x1b[";
const RESET = `${ESC}0m`;

// ── Color ───────────────────────────────────────────────────────────────────

const NAMED = {
  black: 0, red: 1, green: 2, yellow: 3, blue: 4, magenta: 5, cyan: 6, white: 7,
  bright_black: 8, grey: 8, gray: 8, bright_red: 9, bright_green: 10, bright_yellow: 11,
  bright_blue: 12, bright_magenta: 13, bright_cyan: 14, bright_white: 15,
};

function colorDepth(env = process.env) {
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM || "")) return 24;
  // Apple's Terminal.app has 256 colors but no true color.
  if (env.TERM_PROGRAM === "Apple_Terminal") return 8;
  if (/256/.test(env.TERM || "")) return 8;
  if (env.TERM_PROGRAM && /iTerm|WezTerm|vscode|ghostty/i.test(env.TERM_PROGRAM)) return 24;
  return 8;
}

let DEPTH = colorDepth();

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}

function rgbTo256([r, g, b]) {
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const q = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.floor((v - 35) / 40));
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

/** SGR parameters for a color (hex, Rich-style name or colorN); null if unknown. */
function colorParams(spec, background = false) {
  if (!spec) return null;
  const s = String(spec).trim().toLowerCase();
  const rgb = hexRgb(s);
  if (rgb) {
    if (DEPTH === 24) return `${background ? 48 : 38};2;${rgb.join(";")}`;
    return `${background ? 48 : 38};5;${rgbTo256(rgb)}`;
  }
  if (s in NAMED) {
    const n = NAMED[s];
    return n < 8 ? String((background ? 40 : 30) + n) : String((background ? 100 : 90) + n - 8);
  }
  const m = /^color\(?(\d{1,3})\)?$/.exec(s);
  if (m && Number(m[1]) < 256) return `${background ? 48 : 38};5;${m[1]}`;
  return null;
}

function isColor(spec) {
  return colorParams(spec) !== null;
}

/**
 * A style is a space-separated list like Rich's: "bold #ff00aa on #272822",
 * "dim", "italic underline cyan". Returns the SGR opening sequence.
 */
function sgr(style) {
  if (!style || DEPTH === 0) return "";
  const parts = [];
  const words = String(style).split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "bold") parts.push("1");
    else if (w === "dim") parts.push("2");
    else if (w === "italic") parts.push("3");
    else if (w === "underline") parts.push("4");
    else if (w === "reverse") parts.push("7");
    else if (w === "strike") parts.push("9");
    else if (w === "on" && words[i + 1]) { const p = colorParams(words[++i], true); if (p) parts.push(p); }
    else { const p = colorParams(w); if (p) parts.push(p); }
  }
  return parts.length ? `${ESC}${parts.join(";")}m` : "";
}

/** Same hue with lightness lifted into a range that reads on a dark terminal. */
function legibleHex(hex) {
  const rgb = hexRgb(hex);
  if (!rgb) return null;
  let [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = Math.min(Math.max(l, 0.62), 0.82);
  const hue = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) r = g = b = l;
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue(p, q, h + 1 / 3); g = hue(p, q, h); b = hue(p, q, h - 1 / 3);
  }
  return "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

/** The terminal color for a bot: its cli_color, else a legible variant of its UI color. */
function botColor(bot) {
  const cli = String(bot?.cli_color || "").trim();
  if (cli && isColor(cli)) return cli;
  const color = String(bot?.color || bot?.display_color || "").trim();
  if (color) return legibleHex(color) || (isColor(color) ? color : "green");
  return "green";
}

// ── Width ───────────────────────────────────────────────────────────────────

const ANSI_RE = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

function charWidth(cp) {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x2600 && cp <= 0x27bf && [0x2614, 0x2615, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26d4, 0x26ea, 0x26f2, 0x26f3, 0x26f5, 0x26fa, 0x26fd, 0x2705, 0x270a, 0x270b, 0x2728, 0x274c, 0x274e, 0x2753, 0x2754, 0x2755, 0x2757, 0x2795, 0x2796, 0x2797, 0x27b0, 0x27bf].includes(cp)) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  return 1;
}

function visibleWidth(text) {
  let w = 0;
  for (const ch of String(text).replace(ANSI_RE, "")) w += charWidth(ch.codePointAt(0));
  return w;
}

// ── Styled text runs ────────────────────────────────────────────────────────
// A line is built from runs {text, style}; wrapping works on runs so every
// piece keeps its own style and nothing leaks across lines.

function runsWidth(runs) {
  return runs.reduce((n, r) => n + visibleWidth(r.text), 0);
}

function paintRuns(runs, base = "") {
  let out = "";
  for (const r of runs) {
    if (!r.text) continue;
    const open = sgr([base, r.style].filter(Boolean).join(" "));
    out += open ? `${open}${r.text}${RESET}` : r.text;
  }
  return out;
}

/** Word-wrap runs to `width` columns. Long words are broken. */
function wrapRuns(runs, width) {
  width = Math.max(1, width);
  // Split into tokens: words and spaces, each carrying its style.
  const tokens = [];
  for (const r of runs) {
    for (const piece of String(r.text).split(/( +)/)) if (piece) tokens.push({ text: piece, style: r.style, space: /^ +$/.test(piece) });
  }
  const lines = [];
  let line = [], lineW = 0;
  const push = () => {
    while (line.length && line[line.length - 1].space) line.pop();
    lines.push(line); line = []; lineW = 0;
  };
  for (const t of tokens) {
    if (t.text === "\n") { push(); continue; }
    const w = visibleWidth(t.text);
    if (t.space) {
      if (!line.length) continue;
      if (lineW + w > width) { push(); continue; }
      line.push(t); lineW += w; continue;
    }
    if (lineW + w <= width) { line.push(t); lineW += w; continue; }
    if (w <= width) { push(); line.push(t); lineW = w; continue; }
    // A word longer than the line: break it.
    let rest = t.text;
    while (rest) {
      if (lineW >= width) push();
      let take = "", tw = 0;
      for (const ch of rest) {
        const cw = charWidth(ch.codePointAt(0));
        if (tw + cw > width - lineW) break;
        take += ch; tw += cw;
      }
      if (!take) { push(); continue; }
      line.push({ text: take, style: t.style }); lineW += tw;
      rest = rest.slice(take.length);
    }
  }
  if (line.length || !lines.length) push();
  return lines;
}

function padRuns(runs, width, align = "left") {
  const gap = Math.max(0, width - runsWidth(runs));
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return [{ text: " ".repeat(left) }, ...runs, { text: " ".repeat(gap - left) }];
  }
  if (align === "right") return [{ text: " ".repeat(gap) }, ...runs];
  return [...runs, { text: " ".repeat(gap) }];
}

function truncate(text, width) {
  let out = "", w = 0;
  for (const ch of String(text)) {
    const cw = charWidth(ch.codePointAt(0));
    if (w + cw > width - 1) return out + "…";
    out += ch; w += cw;
  }
  return out;
}

// ── Inline markdown ─────────────────────────────────────────────────────────

const STYLE = {
  code: "bold cyan on black",
  link: "bright_blue underline",
  linkUrl: "blue",
  quote: "magenta",
  bullet: "bold yellow",
  number: "yellow",
  hr: "yellow",
  h: ["bold", "bold underline", "bold", "bold dim", "underline", "italic"],
};

/** Parse inline markdown into runs, inheriting `base` style. */
function inline(text, base = "") {
  const runs = [];
  const join = (...s) => s.filter(Boolean).join(" ");
  const add = (t, style) => {
    if (!t) return;
    const last = runs[runs.length - 1];
    if (last && last.style === style) last.text += t;
    else runs.push({ text: t, style });
  };
  let i = 0;
  let plain = "";
  const flush = () => { add(plain, base); plain = ""; };
  const s = String(text);
  while (i < s.length) {
    const c = s[i];
    const rest = s.slice(i);
    if (c === "\\" && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|~<>]/.test(s[i + 1])) { plain += s[i + 1]; i += 2; continue; }
    if (c === "`") {
      const ticks = /^`+/.exec(rest)[0];
      const end = s.indexOf(ticks, i + ticks.length);
      if (end > 0) {
        flush();
        let code = s.slice(i + ticks.length, end);
        if (/^ .* $/.test(code)) code = code.slice(1, -1);
        add(code, join(base, STYLE.code));
        i = end + ticks.length; continue;
      }
    }
    let m;
    if ((m = /^!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) {
      flush();
      for (const r of inline(m[1] || m[2], join(base, STYLE.link))) add(r.text, r.style);
      if (m[1] && m[1] !== m[2]) add(` (${m[2]})`, join(base, STYLE.linkUrl, "dim"));
      i += m[0].length; continue;
    }
    if ((m = /^<(https?:\/\/[^>\s]+)>/.exec(rest))) { flush(); add(m[1], join(base, STYLE.link)); i += m[0].length; continue; }
    if ((m = /^(\*\*\*|___)(?=\S)([\s\S]*?\S)\1(?![*_])/.exec(rest))) {
      flush(); for (const r of inline(m[2], join(base, "bold italic"))) add(r.text, r.style); i += m[0].length; continue;
    }
    if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest)) && !(m[1] === "__" && /\w/.test(s[i - 1] || ""))) {
      flush(); for (const r of inline(m[2], join(base, "bold"))) add(r.text, r.style); i += m[0].length; continue;
    }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      flush(); for (const r of inline(m[1], join(base, "strike"))) add(r.text, r.style); i += m[0].length; continue;
    }
    if ((m = /^([*_])(?=[^\s*_])([\s\S]*?[^\s\\])\1(?![*_\w])/.exec(rest)) && !(m[1] === "_" && /\w/.test(s[i - 1] || ""))) {
      flush(); for (const r of inline(m[2], join(base, "italic"))) add(r.text, r.style); i += m[0].length; continue;
    }
    plain += c; i++;
  }
  flush();
  return runs;
}

// ── Syntax highlighting (Monokai, like Rich's default code theme) ───────────

const MONO = {
  bg: "#272822", text: "#f8f8f2", keyword: "#f92672", string: "#e6db74", number: "#ae81ff",
  comment: "#75715e", func: "#a6e22e", type: "#66d9ef", key: "#f92672", added: "#a6e22e", removed: "#f92672",
};

const KW = {
  python: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case",
  pyconst: "True False None self cls",
  js: "async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield interface type enum implements declare readonly as keyof",
  jsconst: "true false null undefined NaN Infinity",
  sh: "if then else elif fi case esac for while until do done in function return local export readonly declare unset shift exit break continue set source alias",
  go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
  rust: "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
  c: "auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected virtual template typename namespace using new delete try catch throw bool true false nullptr import package final extends implements interface abstract boolean byte",
  sql: "select from where and or not insert into values update set delete create table drop alter add index join left right inner outer on group by order having limit offset as distinct union all case when then else end is null like in exists primary key references default returning with",
  ruby: "def end if elsif else unless while until for in do return class module self nil true false and or not begin rescue ensure yield require puts",
};

const LANG = {
  py: "python", python: "python", python3: "python", js: "js", javascript: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js", mjs: "js", cjs: "js",
  sh: "sh", bash: "sh", zsh: "sh", shell: "sh", console: "sh", shellsession: "sh", go: "go", golang: "go", rs: "rust", rust: "rust",
  c: "c", h: "c", cpp: "c", "c++": "c", cc: "c", java: "c", kotlin: "c", kt: "c", cs: "c", csharp: "c", swift: "c", php: "c", dart: "c", scala: "c",
  sql: "sql", psql: "sql", postgres: "sql", postgresql: "sql", rb: "ruby", ruby: "ruby",
  json: "json", jsonc: "json", json5: "json", yaml: "yaml", yml: "yaml", toml: "yaml", ini: "yaml", env: "yaml", dotenv: "yaml",
  diff: "diff", patch: "diff", html: "html", xml: "html", svg: "html", vue: "html",
  css: "css", scss: "css", less: "css", dockerfile: "sh", docker: "sh", make: "sh", makefile: "sh", ps1: "sh", powershell: "sh",
};

function words(list) { return new Set(String(list || "").split(/\s+/).filter(Boolean)); }

function highlightLine(line, lang, state) {
  const runs = [];
  const add = (text, color) => { if (text) runs.push({ text, style: color }); };
  if (lang === "diff") {
    const color = /^\+(?!\+\+)/.test(line) ? MONO.added : /^-(?!--)/.test(line) ? MONO.removed : /^@@/.test(line) ? MONO.type : /^(diff|index|\+\+\+|---)/.test(line) ? "bold " + MONO.text : MONO.text;
    add(line, color);
    return runs;
  }
  if (lang === "html") {
    let rest = line;
    while (rest) {
      const m = /^(<!--.*?-->|<\/?[\w:-]+|\/?>|[\w:-]+(?==)|"[^"]*"|'[^']*'|[^<>"'=\w]+|[\s\S])/.exec(rest);
      const t = m[0];
      if (t.startsWith("<!--")) add(t, MONO.comment);
      else if (/^<\/?[\w:-]+$/.test(t) || /^\/?>$/.test(t)) add(t, MONO.keyword);
      else if (/^["']/.test(t)) add(t, MONO.string);
      else if (/^[\w:-]+$/.test(t) && rest[t.length] === "=") add(t, MONO.func);
      else add(t, MONO.text);
      rest = rest.slice(t.length);
    }
    return runs;
  }
  const family = LANG[lang] || null;
  const kw = words(family === "python" ? KW.python : family === "js" ? KW.js : family === "sh" ? KW.sh : family === "go" ? KW.go
    : family === "rust" ? KW.rust : family === "c" ? KW.c : family === "ruby" ? KW.ruby : family === "sql" ? KW.sql : family === "css" ? "" : "");
  const consts = words(family === "python" ? KW.pyconst : family === "ruby" ? "" : KW.jsconst);
  const lineComment = family === "python" || family === "sh" || family === "yaml" || family === "ruby" ? "#"
    : family === "sql" ? "--" : family ? "//" : null;
  const blockComments = family === "js" || family === "c" || family === "go" || family === "rust" || family === "css";
  let i = 0;
  if (state.inBlock) {
    const end = line.indexOf(state.inBlock);
    if (end < 0) { add(line, state.inBlockColor); return runs; }
    add(line.slice(0, end + state.inBlock.length), state.inBlockColor);
    i = end + state.inBlock.length;
    state.inBlock = null;
  }
  if (family === "yaml") {
    const m = /^(\s*-?\s*)([\w.\-"' ]+?)(\s*[:=])(\s|$)/.exec(line);
    if (m && !line.trimStart().startsWith("#")) {
      add(m[1], MONO.text); add(m[2], MONO.keyword); add(m[3], MONO.text); i = m[1].length + m[2].length + m[3].length;
    } else if (/^\s*\[.*\]\s*$/.test(line)) { add(line, MONO.type); return runs; }
  }
  if (family === "sh" && /^\s*\$ /.test(line)) { const m = /^\s*\$ /.exec(line); add(m[0], MONO.comment); i = m[0].length; }
  while (i < line.length) {
    const rest = line.slice(i);
    let m;
    if (lineComment && rest.startsWith(lineComment) && !(family === "sh" && rest.startsWith("#!") === false && i > 0 && /[\w$]/.test(line[i - 1]))) {
      add(rest, MONO.comment); break;
    }
    if (blockComments && rest.startsWith("/*")) {
      const end = rest.indexOf("*/", 2);
      if (end < 0) { add(rest, MONO.comment); state.inBlock = "*/"; state.inBlockColor = MONO.comment; break; }
      add(rest.slice(0, end + 2), MONO.comment); i += end + 2; continue;
    }
    if (family === "python" && (m = /^([rbuf]{0,2})("""|''')/i.exec(rest))) {
      const q = m[2];
      const end = rest.indexOf(q, m[0].length);
      if (end < 0) { add(rest, MONO.string); state.inBlock = q; state.inBlockColor = MONO.string; break; }
      add(rest.slice(0, end + 3), MONO.string); i += end + 3; continue;
    }
    if (family === "js" && rest[0] === "`") {
      const end = rest.indexOf("`", 1);
      if (end < 0) { add(rest, MONO.string); state.inBlock = "`"; state.inBlockColor = MONO.string; break; }
      add(rest.slice(0, end + 1), MONO.string); i += end + 1; continue;
    }
    if ((m = /^([rbuf]{0,2})?("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)/i.exec(rest)) && (m[1] === undefined || m[1] === "" || family === "python")) {
      if (!(family === "rust" && rest[0] === "'" && /^'[a-z_]+\b(?!')/.test(rest))) {
        const isKey = family === "json" && /^\s*:/.test(line.slice(i + m[0].length));
        add(m[0], isKey ? MONO.keyword : MONO.string); i += m[0].length; continue;
      }
    }
    if ((m = /^(0x[0-9a-f_]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?[a-z]*)\b/i.exec(rest)) && !/[\w$]/.test(line[i - 1] || "")) {
      add(m[0], MONO.number); i += m[0].length; continue;
    }
    if (family === "sh" && (m = /^\$\{?[\w@#?*!-]+\}?/.exec(rest))) { add(m[0], MONO.type); i += m[0].length; continue; }
    if (family === "python" && (m = /^@[\w.]+/.exec(rest))) { add(m[0], MONO.func); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
      const word = m[0];
      const next = line.slice(i + word.length);
      const prev = line.slice(0, i);
      const lookup = family === "sql" ? word.toLowerCase() : word;
      if (kw.has(lookup)) add(word, MONO.keyword);
      else if (family === "json" ? /^(true|false|null)$/.test(word) : consts.has(word)) add(word, MONO.type);
      else if (/\b(def|function|fn|func|class|struct|enum|interface|trait|type)\s+$/.test(prev)) add(word, MONO.func);
      else if (family && family !== "sh" && family !== "sql" && /^\s*\(/.test(next)) add(word, MONO.func);
      else if (family && family !== "sh" && /^[A-Z][a-z]\w*$/.test(word)) add(word, MONO.type);
      else add(word, MONO.text);
      i += word.length; continue;
    }
    if ((m = /^(===|!==|==|!=|<=|>=|=>|->|&&|\|\||[-+*/%=<>!&|^~?:])/.exec(rest)) && family && family !== "json" && family !== "yaml") {
      add(m[0], MONO.keyword); i += m[0].length; continue;
    }
    add(rest[0], MONO.text); i++;
  }
  return runs;
}

/** A fenced code block as Rich draws it: Monokai background, 1-cell padding. */
function renderCode(code, lang, width) {
  const bg = `on ${MONO.bg}`;
  const inner = Math.max(4, width - 2);
  const state = {};
  const lines = [];
  const blank = paintRuns([{ text: " ".repeat(width) }], bg);
  lines.push(blank);
  const key = String(lang || "").toLowerCase().replace(/^\{?\.?/, "").replace(/[}\s].*$/, "");
  const known = key && (LANG[key] || key === "diff" || key === "html");
  const src = code.replace(/\t/g, "    ").replace(/\n$/, "").split("\n");
  for (const raw of src) {
    const runs = known ? highlightLine(raw, LANG[key] || key, state) : [{ text: raw, style: MONO.text }];
    // Keep leading indentation when wrapping code.
    const wrapped = wrapCodeRuns(runs, inner);
    for (const w of wrapped) lines.push(paintRuns([{ text: " " }, ...padRuns(w, inner), { text: " " }], bg));
  }
  lines.push(blank);
  return lines;
}

function wrapCodeRuns(runs, width) {
  const out = [];
  let line = [], w = 0;
  for (const r of runs) {
    for (const ch of r.text) {
      const cw = charWidth(ch.codePointAt(0));
      if (w + cw > width) { out.push(line); line = []; w = 0; }
      const last = line[line.length - 1];
      if (last && last.style === r.style) last.text += ch; else line.push({ text: ch, style: r.style });
      w += cw;
    }
  }
  out.push(line);
  return out;
}

// ── Block markdown ──────────────────────────────────────────────────────────

const FENCE_RE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const LIST_RE = /^( *)([-*+]|\d{1,9}[.)])(?: +(.*)|$)/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/**
 * Split markdown into top-level blocks (source text each), so a streaming
 * reply can commit finished blocks and keep redrawing only the last one.
 * Returns [{src, closed}] where closed means a later line ended the block.
 */
function splitBlocks(md) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let cur = [], fence = null, kind = null;
  const close = () => { if (cur.length) blocks.push({ src: cur.join("\n"), closed: true }); cur = []; kind = null; };
  for (const line of lines) {
    if (fence) {
      cur.push(line);
      const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) { fence = null; close(); }
      continue;
    }
    const fm = FENCE_RE.exec(line);
    if (fm) { close(); fence = fm[2]; cur.push(line); kind = "code"; continue; }
    if (!line.trim()) {
      // A blank line inside a list keeps the list together when it continues.
      if (kind === "list") { cur.push(line); continue; }
      close(); continue;
    }
    if (kind === "list") {
      const lm = LIST_RE.exec(line);
      const head = LIST_RE.exec(cur[0]);
      // Bullets and numbers at the list's own indent are two different lists.
      if (lm && head && lm[1].length <= head[1].length && /\d/.test(lm[2]) !== /\d/.test(head[2])) close();
    }
    if (kind === "list") {
      const indented = /^( {2,}|\t)/.test(line);
      if (LIST_RE.test(line) || indented || (cur[cur.length - 1] || "").trim()) {
        if (!LIST_RE.test(line) && !indented && !(cur[cur.length - 1] || "").trim()) { close(); }
        else { cur.push(line); continue; }
      } else close();
    }
    if (/^ {0,3}#{1,6}(\s|$)/.test(line) || /^ {0,3}([-*_])( *\1){2,} *$/.test(line)) { close(); blocks.push({ src: line, closed: true }); continue; }
    if (LIST_RE.test(line) && kind !== "list") { close(); kind = "list"; cur.push(line); continue; }
    if (/^ {0,3}>/.test(line) && kind !== "quote") { close(); kind = "quote"; }
    if (/^\s*\|/.test(line) && kind !== "table" && !cur.length) kind = "table";
    cur.push(line);
  }
  if (cur.length) blocks.push({ src: cur.join("\n"), closed: false });
  // Trailing blank-separated lists end at a blank line when nothing followed.
  return blocks.map((b) => ({ ...b, src: b.src.replace(/\n+$/, "") })).filter((b) => b.src.trim());
}

/** Render markdown to an array of terminal lines `width` columns wide. */
function renderMarkdown(md, width, { tight = false } = {}) {
  width = Math.max(tight ? 8 : 20, width);
  const out = [];
  const blocks = splitBlocks(md);
  for (let b = 0; b < blocks.length; b++) {
    const lines = renderBlock(blocks[b].src, width, !blocks[b].closed);
    if (!lines.length) continue;
    if (out.length && !tight) out.push("");
    out.push(...lines);
  }
  return out;
}

function renderBlock(src, width, open = false) {
  const lines = src.split("\n");
  const first = lines[0];
  let m;
  if ((m = FENCE_RE.exec(first))) {
    const fence = m[2];
    let body = lines.slice(1);
    const last = body[body.length - 1];
    if (body.length && new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(last)) body = body.slice(0, -1);
    const indent = m[1].length;
    return renderCode(body.map((l) => l.slice(Math.min(indent, l.length - l.trimStart().length))).join("\n"), m[3], width);
  }
  if ((m = /^ {0,3}(#{1,6})\s*(.*?)\s*#*\s*$/.exec(first)) && lines.length === 1) {
    const level = m[1].length;
    const runs = inline(m[2], STYLE.h[level - 1]);
    if (level === 1) {
      const inner = width - 4;
      const body = wrapRuns(runs, inner).map((l) => `┃ ${paintRuns(padRuns(l, inner, "center"))} ┃`);
      return [`┏${"━".repeat(width - 2)}┓`, ...body, `┗${"━".repeat(width - 2)}┛`];
    }
    return wrapRuns(runs, width).map((l) => paintRuns(padRuns(l, width, "center")).replace(/\s+$/, ""));
  }
  if (/^ {0,3}([-*_])( *\1){2,} *$/.test(first) && lines.length === 1) return [paintRuns([{ text: "─".repeat(width), style: STYLE.hr }])];
  if (/^ {0,3}>/.test(first)) {
    const inner = lines.map((l) => l.replace(/^ {0,3}> ?/, "")).join("\n");
    const prefix = paintRuns([{ text: "▌ ", style: STYLE.quote }]);
    return renderMarkdownStyled(inner, width - 2, STYLE.quote).map((l) => prefix + l);
  }
  if (LIST_RE.test(first)) return renderList(lines, width);
  if (lines.length >= 2 && /\|/.test(first) && TABLE_SEP_RE.test(lines[1])) return renderTable(lines, width);
  // While a table header streams in, its separator may not have arrived yet.
  if (open && /^\s*\|/.test(first) && lines.length <= 2) return lines.map((l) => paintRuns([{ text: l, style: "dim" }]));
  // Paragraph: soft breaks become spaces (as Rich renders them); a trailing
  // double space or backslash is a hard break.
  const text = lines.map((l, i) => (i < lines.length - 1 && /( {2,}|\\)$/.test(l) ? l.replace(/( {2,}|\\)$/, "") + "\n" : l.trim() + (i < lines.length - 1 ? " " : ""))).join("");
  const runs = [];
  for (const part of text.split(/(\n)/)) {
    if (part === "\n") runs.push({ text: "\n" });
    else runs.push(...inline(part));
  }
  return wrapRuns(runs, width).map((l) => paintRuns(l));
}

function renderMarkdownStyled(md, width, base) {
  // Block quotes: render inner markdown, then tint plain text.
  return renderMarkdown(md, width).map((l) => {
    const open = sgr(base);
    return open ? open + l.replace(/\x1b\[0m/g, `${RESET}${open}`) + RESET : l;
  });
}

function renderList(lines, width) {
  // Group items: an item starts at a marker line with the list's indent.
  const baseIndent = LIST_RE.exec(lines[0])[1].length;
  const items = [];
  for (const line of lines) {
    const m = LIST_RE.exec(line);
    if (m && m[1].length <= baseIndent + 1) items.push({ marker: m[2], body: [m[3] || ""] });
    else if (items.length) items[items.length - 1].body.push(line.replace(new RegExp(`^ {0,${baseIndent + Math.max(2, (items[items.length - 1].marker.length + 1))}}`), ""));
  }
  const ordered = /\d/.test(items[0]?.marker || "");
  const start = ordered ? parseInt(items[0].marker, 10) : 1;
  const numWidth = ordered ? String(start + items.length - 1).length + 1 : 0;
  const out = [];
  items.forEach((item, idx) => {
    const label = ordered ? `${String(start + idx)}.`.padStart(numWidth) : "•";
    const gutter = ordered ? ` ${label} ` : ` ${label} `;
    const gw = visibleWidth(gutter);
    // Strip trailing blank lines; a task-list checkbox becomes a glyph.
    let body = item.body.join("\n").replace(/\n+$/, "");
    body = body.replace(/^\[( |x|X)\] /, (_, c) => (c === " " ? "☐ " : "☑ "));
    const rendered = renderMarkdown(body, width - gw, { tight: true });
    const mark = paintRuns([{ text: gutter, style: ordered ? STYLE.number : STYLE.bullet }]);
    rendered.forEach((l, i) => out.push((i === 0 ? mark : " ".repeat(gw)) + l));
    if (!rendered.length) out.push(mark);
  });
  return out;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "", tick = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (c === "`") tick = !tick;
    if (c === "|" && !tick) { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function renderTable(lines, width) {
  const header = splitRow(lines[0]);
  const aligns = splitRow(lines[1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : "left"));
  const rows = lines.slice(2).filter((l) => l.trim()).map(splitRow);
  const n = Math.max(header.length, ...rows.map((r) => r.length));
  const cell = (r, i) => inline(r[i] || "");
  const headRuns = header.map((_, i) => inline(header[i] || "", "bold"));
  while (headRuns.length < n) headRuns.push([]);
  const bodyRuns = rows.map((r) => Array.from({ length: n }, (_, i) => cell(r, i)));
  // Natural widths, then shrink the widest columns until the table fits.
  const natural = Array.from({ length: n }, (_, i) => Math.max(3, runsWidth(headRuns[i]), ...bodyRuns.map((r) => runsWidth(r[i]))));
  const minimum = Array.from({ length: n }, (_, i) => Math.min(natural[i], Math.max(3, ...[headRuns[i], ...bodyRuns.map((r) => r[i])].flatMap((runs) => runs.flatMap((x) => x.text.split(/\s+/)).map((w) => Math.min(visibleWidth(w), 12))))));
  const overhead = 3 * n + 1;
  const widths = [...natural];
  let total = widths.reduce((a, b) => a + b, 0) + overhead;
  while (total > width) {
    let k = -1;
    for (let i = 0; i < n; i++) if (widths[i] > minimum[i] && (k < 0 || widths[i] > widths[k])) k = i;
    if (k < 0) {
      for (let i = 0; i < n; i++) if (widths[i] > 3 && (k < 0 || widths[i] > widths[k])) k = i;
      if (k < 0) break;
    }
    widths[k]--; total--;
  }
  const border = (l, mid, r) => paintRuns([{ text: l + widths.map((w) => "─".repeat(w + 2)).join(mid) + r, style: "dim" }]);
  const bar = paintRuns([{ text: "│", style: "dim" }]);
  const row = (cells, style) => {
    const wrapped = cells.map((runs, i) => wrapRuns(runs, widths[i]));
    const height = Math.max(...wrapped.map((w) => w.length));
    const out = [];
    for (let h = 0; h < height; h++) {
      out.push(bar + wrapped.map((w, i) => " " + paintRuns(padRuns(w[h] || [], widths[i], aligns[i] || "left"), style) + " ").join(bar) + bar);
    }
    return out;
  };
  return [
    border("┌", "┬", "┐"),
    ...row(headRuns),
    border("├", "┼", "┤"),
    ...bodyRuns.flatMap((r) => row(r)),
    border("└", "┴", "┘"),
  ];
}

// ── Panel ───────────────────────────────────────────────────────────────────

/** A rounded Rich-style panel around `bodyLines` with a centered title. */
function panel(bodyLines, { title = [], color = "green", width, padX = 2, padY = 1 }) {
  const inner = width - 2 - padX * 2;
  const bc = sgr(color);
  const edge = (t) => (bc ? `${bc}${t}${RESET}` : t);
  let top;
  const tw = runsWidth(title);
  if (title.length && tw + 4 <= width - 2) {
    const left = Math.floor((width - 2 - tw - 2) / 2);
    const right = width - 2 - tw - 2 - left;
    top = edge("╭" + "─".repeat(left) + " ") + paintRuns(title) + edge(" " + "─".repeat(right) + "╮");
  } else top = edge("╭" + "─".repeat(width - 2) + "╮");
  const side = edge("│");
  const pad = " ".repeat(padX);
  const blank = side + " ".repeat(width - 2) + side;
  const body = bodyLines.map((l) => side + pad + l + " ".repeat(Math.max(0, inner - visibleWidth(l))) + pad + side);
  return [top, ...Array(padY).fill(blank), ...body, ...Array(padY).fill(blank), edge("╰" + "─".repeat(width - 2) + "╯")];
}

/** Title runs for a reply panel: bold bot name in its color, dim [model]. */
function panelTitle(name, color, model) {
  const runs = [{ text: name || "Assistant", style: `bold ${color}` }];
  if (model) runs.push({ text: " " }, { text: `[${model}]`, style: "dim" });
  return runs;
}

/**
 * The first paragraph of a reply goes in the panel; the rest renders below,
 * like the old CLI. The split is the first blank line outside a code fence.
 */
function splitFirst(text, { final = true } = {}) {
  const s = String(text).replace(/^\s*\n/, "");
  const lines = s.split("\n");
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const fm = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (fm) { if (!fence) fence = fm[1]; else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null; continue; }
    if (!fence && !lines[i].trim() && i > 0) {
      // A list keeps going across blank lines when the next line continues it.
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (LIST_RE.test(lines[i - 1]) && next !== undefined && LIST_RE.test(next)) continue;
      // Streaming: a list may still continue past this blank line.
      if (!final && next === undefined && LIST_RE.test(lines[i - 1])) return { first: s, rest: "", split: false };
      return { first: lines.slice(0, i).join("\n"), rest: lines.slice(i + 1).join("\n"), split: true };
    }
  }
  return { first: s, rest: "", split: false };
}

/** Render a whole reply: panel + remainder. */
function renderReply(text, { name, color, model, width }) {
  const { first, rest } = splitFirst(text);
  const out = panel(renderMarkdown(first.trim(), width - 6), { title: panelTitle(name, color, model), color, width });
  if (rest.trim()) out.push(...renderMarkdown(rest.trim(), width));
  return out;
}

// ── Tool activity ───────────────────────────────────────────────────────────

const PRIMARY_KEYS = ["command", "file_path", "path", "pattern", "query", "url", "description", "prompt", "code", "text", "content", "subagent_type"];
const BADGE = {
  bash: ["#6be6b4", "#123d35"], read: ["#7ed7ff", "#153a56"], agent: ["#7fdfff", "#133851"],
  grep: ["#86e1ca", "#163b36"], edit: ["#ffbf7a", "#4c3320"], write: ["#ffbf7a", "#4c3320"],
};

function parseArgs(args) {
  if (!args) return {};
  if (typeof args === "string") {
    try { const v = JSON.parse(args); return v && typeof v === "object" && !Array.isArray(v) ? v : { value: args }; } catch { return { value: args }; }
  }
  return typeof args === "object" ? args : {};
}

function middle(value, max) {
  if (visibleWidth(value) <= max) return value;
  const left = Math.floor(max / 2) - 2;
  const right = max - left - 3;
  return `${value.slice(0, left)}...${value.slice(-right)}`;
}

function toolPreview(args) {
  const obj = parseArgs(args);
  const keys = Object.keys(obj);
  const key = PRIMARY_KEYS.find((k) => k in obj) ?? keys[0];
  if (key === undefined) return { key: null, preview: "", extra: 0 };
  const raw = obj[key];
  let value = (typeof raw === "string" ? raw : JSON.stringify(raw) ?? "").split(/\s+/).filter(Boolean).join(" ");
  const home = /^\/(home|Users)\/[^/]+\//.exec(value);
  if (home) value = "~/" + value.slice(home[0].length);
  const max = key === "file_path" || key === "path" ? 88 : key === "command" ? 96 : key === "description" || key === "prompt" ? 84 : 90;
  return { key, preview: middle(value, max), extra: Math.max(0, keys.length - 1) };
}

/** One tool call line: colored name badge, primary argument, "+N args". */
function toolCallLine(name, args, { plain = false } = {}) {
  const { key, preview, extra } = toolPreview(args);
  if (plain) return `-> ${name}: ${name}${key ? `(${key}=${preview}${extra ? `, +${extra}` : ""})` : ""}`;
  const [fg, bg] = BADGE[String(name).toLowerCase()] || ["#c8d3dc", "#32424f"];
  const runs = [{ text: ` ${name} `, style: `bold ${fg} on ${bg}` }];
  if (preview) runs.push({ text: "  " }, { text: preview, style: "#c8d3dc" });
  if (extra) runs.push({ text: "  " }, { text: `+${extra} ${extra === 1 ? "arg" : "args"}`, style: "#7f8a96" });
  return paintRuns(runs);
}

/** A finished tool's result line: ✓, badge, first part of the output. */
function toolResultLine(name, result, { plain = false } = {}) {
  const text = middle(String(typeof result === "string" ? result : JSON.stringify(result)).split(/\s+/).filter(Boolean).join(" "), 96);
  if (plain) return `<- ${name}: ${text}`;
  const [fg, bg] = BADGE[String(name).toLowerCase()] || ["#c8d3dc", "#32424f"];
  return paintRuns([{ text: "✓", style: "bold #82d59d" }, { text: " " }, { text: ` ${name} `, style: `bold ${fg} on ${bg}` }, { text: "  " }, { text, style: "#d6dccf" }]);
}

module.exports = {
  sgr, RESET, paintRuns, inline, wrapRuns, visibleWidth, truncate, colorParams, isColor, legibleHex, botColor,
  renderMarkdown, renderCode, splitBlocks, renderBlock, panel, panelTitle, splitFirst, renderReply,
  toolCallLine, toolResultLine, toolPreview,
  setColorDepth: (d) => { DEPTH = d; },
};
