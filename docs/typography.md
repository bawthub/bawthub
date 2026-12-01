# Readable typography

Ordinary UI text has a **12px default floor**. Appearance → **Minimum text size**
raises that floor to 13, 14, 15, or 16px. The existing per-user preferences API
persists `minimum-text-size`; no schema or new storage mechanism is required.
`AppPreferencesSync` applies the validated numeric value to the root
`--minimum-text-size` variable. Updates are immediate; a larger role never shrinks.

## Shared roles

Use these Tailwind utilities instead of arbitrary font-size utilities or the
fixed small Tailwind defaults:

| Utility | Nominal size | Intended use |
| --- | ---: | --- |
| `text-caption` | 12px | Dense metadata, timestamps, compact table headers |
| `text-label` | 13px | Short labels and compact controls |
| `text-body` | 14px | General UI copy |
| `text-reading` | 16px | Reading content and form text |
| `text-title` | 18px | Small section titles |
| `text-subtitle` | 20px | Larger section titles |
| `text-heading` | 24px | Page headings |
| `text-display` | 32px | Display headings |

Each role is the maximum of its nominal pixels, equivalent rem value, and the
selected floor. Browser defaults larger than 16px remain effective. For library
APIs/inline styles use `var(--text-label)` etc. Smaller inherited markdown sizes
must use `max(var(--text-caption), relative-size)` at **each** shrinking boundary;
clamping only an ancestor still allows nested lists, code, and tables to shrink.

## Explicit exceptions

- Chat's central S/M/L/XL table retains its nominal body/reasoning/header sizes,
  each clamped to the selected minimum. `text-tool` also clamps inherited
  `--tool-fs`; the smallest tool setting now starts at 12px.
- `text-diff-code` starts at caption size. Deliberate reader zoom multiplies that
  value and may go below the floor; ordinary reader controls do not shrink.
- Avatar letters/emoji and menu glyphs retain their geometric sizing, as do
  aria-hidden provider SVG wrappers. They are not ordinary UI copy.
- Safari's coarse-pointer input override stays at 16px to prevent focus zoom.
- Developer-console styling is not rendered UI; the in-app log viewer discards
  incoming font-size styling rather than displaying tiny logged content.
- Standalone setup-wizard and Python TTS status HTML define the same default
  scale locally. They do not mount the authenticated SPA preferences provider,
  so the saved SPA minimum does not apply to those independent documents.

## Guard and verification

`python3 scripts/check_typography.py` runs in the normal pre-commit hooks. It
scans maintained frontend TS/TSX/CSS/HTML/SVG and standalone HTML templates,
including newly added production files. It rejects arbitrary size utilities,
fixed small utilities, sub-floor literals/library settings, and unguarded
shrinking relative sizes. Exact exceptions live in the checker, not blanket
component/directory exclusions. This lexical check is not whole-program CSS
analysis; computed-style tests remain necessary for inheritance and layout.

```sh
python3 scripts/check_typography.py --json > /tmp/typography-inventory.json
python3 -m unittest discover -s scripts -p test_check_typography.py
```

`frontend/scripts/typography-check.html` is a Vite-only rendered fixture using
real chat/markdown/tool/diff components, not an app route. Browser checks should
intercept preference reads/writes, other API requests, and WebSockets before
loading it. Exercise all four bubble sizes at 12px and 16px floors, both desktop
and 375px: inspect nested lists/code/tables/small/sup/sub, unchanged larger text,
and deliberate diff zoom. On the actual routed app also check home, tasks,
chat, tools, and Appearance at both widths/floors, including immediate selection
updates and a reload against persisted preference responses. Never use real
preference writes just to validate layout.
