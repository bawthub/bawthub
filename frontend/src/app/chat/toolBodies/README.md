# Tool-card rendering

All providers share `../ClaudeToolCallCard.tsx`. Its name is historical: do
not add a second provider-specific card or restore the retired `tools/kinds`
and `ToolCallShell` scaffold.

## Routing and extension points

- `../toolPresentation.ts` normalizes tool names, including Codex native
  aliases and namespaced MCP names. Body routing does not depend on provider
  metadata; keep that metadata intact for other consumers.
- `../toolRegistry.ts` owns header metadata, color families and layout flags.
  Use `getToolMeta(call.name)` rather than another name-to-icon mapping.
- `../ClaudeToolCallCard.tsx` selects native bodies from this directory by
  normalized name. `ClaudeToolBodyFullscreen` gives Edit and MultiEdit their
  split-view bodies; other tools reuse their inline body. The switch avoids
  a module-initialization cycle with the nested `AgentSubagentBody`.
- `../toolResults/summaries.ts` owns result matching and header summaries.
  `../toolResults/registry.tsx` maps those renderer IDs to result bodies.
  Registered result bodies run before native-body dispatch and receive a
  fallback for payloads they cannot parse. Unknown tools retain a generic
  body.

To support a new native tool, add normalization only if its wire name needs
an alias, add metadata to `toolRegistry.ts`, and wire its body into the
existing card's switch. Add fullscreen dispatch only when a different
fullscreen body is needed. A new harness should feed the same tool activity
shape and name normalization, not choose a card by provider.

For a specialized MCP/result body, add its matcher and summary to
`toolResults/summaries.ts`, register its body under the same ID in
`toolResults/registry.tsx`, and preserve the supplied fallback when parsing
fails. Test native aliases, namespaced/bare MCP forms where applicable, and
unknown or malformed payloads using the existing tool presentation and
result-body tests.

## Layout constraints

Tool cards live in virtualized message rows. Do not animate card height or
use broad `transition-all` on card wrappers: implicit layout transitions
fight row measurement. Keep transitions scoped to their intended property.
Expansion state belongs to the existing tool-card expansion memory; do not
introduce another local-only expansion store.
