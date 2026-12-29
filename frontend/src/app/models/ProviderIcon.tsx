"use client";

import { splitNumbered } from "@/app/providers/useProviders";
import React from "react";
import { Box, Cloud, Cpu, Waypoints } from "lucide-react";

/**
 * Per-provider brand glyph for the usage popover header.
 *
 * Each provider gets its OWN template entry below. Logos are the real brand
 * marks (Anthropic / OpenAI / Google / xAI-Grok), NOT approximations. `codex`
 * is an OpenAI product so it reuses the OpenAI mark; `local`/`other` aren't
 * brands and get neutral lucide glyphs.
 *
 * Provider keys match `ProviderUsage.provider` from the usage endpoint
 * (e.g. claude | openai | google | grok | codex | local | other). Aliases are
 * included so the model-namespace key (anthropic) and product names (gemini,
 * xai, chatgpt) all resolve too.
 *
 * Brand glyphs render at `currentColor` unless they carry intrinsic colors
 * (Google), so the caller controls tint via the wrapping `className`.
 */

type GlyphProps = { className?: string };

/* ------------------------------- templates ------------------------------- */

function AnthropicGlyph({ className }: GlyphProps): React.ReactElement {
  // Claude radial sunburst mark (svgl.app/library/claude-ai-icon) — intrinsic
  // brand orange.
  return (
    <svg viewBox="0 0 256 257" fill="#D97757" aria-hidden className={className}>
      <path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" />
    </svg>
  );
}

function OpenAIGlyph({ className }: GlyphProps): React.ReactElement {
  // Official OpenAI knot mark.
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.1419.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 8.5827V6.2503a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
    </svg>
  );
}

function GoogleGlyph({ className }: GlyphProps): React.ReactElement {
  // Google Gemini star mark (simpleicons.org/googlegemini) — intrinsic brand
  // purple. Google's LLM provider brand.
  return (
    <svg viewBox="0 0 24 24" fill="#8E75B2" aria-hidden className={className}>
      <path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" />
    </svg>
  );
}

function ZaiGlyph({ className }: GlyphProps): React.ReactElement {
  // Z.ai / GLM mark (@lobehub/icons) — monochrome, follows currentColor.
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden className={className}>
      <path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" />
    </svg>
  );
}

function KimiGlyph({ className }: GlyphProps): React.ReactElement {
  // Moonshot AI / Kimi crescent mark — monochrome, follows currentColor.
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d="M20.37 19.32a10 10 0 1 1 0-14.64 1 1 0 0 1-1.3 1.16 7.5 7.5 0 1 0 0 12.32 1 1 0 0 1 1.3 1.16Z" />
    </svg>
  );
}

function GrokGlyph({ className }: GlyphProps): React.ReactElement {  // Real xAI / Grok mark (svgl.app, scaled to a 1024 viewBox).
  return (
    <svg viewBox="0 0 1024 1024" fill="currentColor" aria-hidden className={className}>
      <path d="M395.479 633.828 735.91 381.105c16.689-12.39 40.544-7.557 48.496 11.687 41.854 101.493 23.155 223.461-60.118 307.204-83.272 83.743-199.137 102.108-305.041 60.281l-115.691 53.866c165.934 114.059 367.431 85.852 493.345-40.861 99.875-100.439 130.807-237.345 101.884-360.806l.262.263c-41.942-181.369 10.311-253.865 117.351-402.106 2.53-3.515 5.07-7.03 7.6-10.633L883.144 141.651v-.439L395.392 633.916" />
      <path d="M325.226 695.251C206.128 580.84 226.662 403.776 328.285 301.668c75.146-75.571 198.264-106.414 305.741-61.072L749.454 186.994c-20.797-15.114-47.447-31.371-78.03-42.794C533.19 86.9942 367.693 115.465 255.323 228.382 147.234 337.081 113.244 504.215 171.613 646.833c43.603 106.59-27.874 181.985-99.875 258.083C46.224 931.893 20.622 958.87 0 987.429L325.139 695.339" />
    </svg>
  );
}

/**
 * Provider → glyph template. Adding a provider = adding one entry here.
 */
const PROVIDER_GLYPHS: Record<string, (p: GlyphProps) => React.ReactElement> = {
  // Anthropic / Claude (usage endpoint returns "claude").
  claude: AnthropicGlyph,
  anthropic: AnthropicGlyph,
  anthropic_api: AnthropicGlyph,
  // OpenAI + its products. Live usage key is "openai_chatgpt"; Codex is OpenAI.
  openai_chatgpt: OpenAIGlyph,
  openai_api: OpenAIGlyph,
  openai: OpenAIGlyph,
  chatgpt: OpenAIGlyph,
  codex: OpenAIGlyph,
  // Z.ai / GLM (live usage key is "zai").
  zai: ZaiGlyph,
  // Moonshot AI / Kimi.
  kimi: KimiGlyph,
  moonshot: KimiGlyph,
  // Google / Gemini.
  google: GoogleGlyph,
  gemini: GoogleGlyph,
  // xAI / Grok.
  grok: GrokGlyph,
  xai: GrokGlyph,
  // OpenRouter — multi-provider router; waypoints reads as "routes".
  openrouter: ({ className }) => <Waypoints className={className} aria-hidden />,
  local: ({ className }) => <Cpu className={className} aria-hidden />,
  "ollama-cloud": ({ className }) => <Cloud className={className} aria-hidden />,
  other: ({ className }) => <Box className={className} aria-hidden />,
};

/* -------------------------------- component ------------------------------ */

export default function ProviderIcon({
  provider,
  className = "h-4 w-4",
}: {
  provider: string | null | undefined;
  className?: string;
}): React.ReactElement {
  const key = (provider ?? "other").toLowerCase();
  const Glyph = PROVIDER_GLYPHS[key] ?? PROVIDER_GLYPHS[splitNumbered(key).base] ?? PROVIDER_GLYPHS.other;
  return <Glyph className={className} />;
}
