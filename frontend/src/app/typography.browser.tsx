import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import "./globals.css";
import { PreferencesProvider } from "@/lib/preferences";
import AppPreferencesSync from "./AppPreferencesSync";
import { useChatBubbleSizeClasses } from "./chat/chatBubbleSize";
import ChatBubble from "@/lib/ChatBubble";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import DiffView from "@/app/diffs/DiffView";

const markdown = "### Heading\n\nParagraph with `inline code` and **emphasis**.\n\n- Level one with `inline code`\n  - Level two\n    - Level three with `inline code`\n\n```ts\nconst readable = true;\n```\n\n| Item | Detail |\n| --- | --- |\n| key | `nested inline code` |\n\n> Quoted content and `inline code`.";
function Fixture() {
  const size = useChatBubbleSizeClasses();
  return <main className="mx-auto max-w-4xl space-y-4 p-3 text-reading">
    <h1 className="text-heading">Typography rendering fixture</h1>
    <section id="compact"><ChatBubble content={markdown} role="assistant" palette={null} compact /></section>
    <section id="user"><RichMarkdown content={markdown} className={`markdown-body chat-markdown ${size.userBody}`} /></section>
    <section id="assistant"><RichMarkdown content={markdown} className={`markdown-body chat-markdown ${size.assistantBody}`} /></section>
    <section id="reasoning" className={size.reasoningBody}>Readable reasoning</section>
    <section id="reasoning-header" className={size.reasoningHeader}>Reasoning header</section>
    <section id="tool" style={{ "--tool-fs": size.toolText } as React.CSSProperties}><div className="text-tool">Readable tool body</div></section>
    <section id="diff"><DiffView oldValue="const before = true;" newValue="const after = true;" /></section>
    <section id="larger" className="text-heading">Larger text never shrinks</section>
    <small id="small">Small with <sup>superscript</sup> and <sub>subscript</sub></small>
  </main>;
}
createRoot(document.getElementById("fixture")!).render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><PreferencesProvider><AppPreferencesSync /><Fixture /></PreferencesProvider></MemoryRouter></QueryClientProvider>);
