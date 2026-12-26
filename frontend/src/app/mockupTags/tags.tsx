/**
 * The `<bh-…>` tags (TASK-3876). Each entry only maps attributes onto a real
 * app component; markup and classes belong to that component, never to this
 * file. Loaded on demand by `useMockupTags`, so pages without tags pay nothing.
 * The list bots read is `ui-ux-guidelines/references/mockup-tags.md` in agent-skills.
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import SettingRow from "@/app/(app)/(dashboard)/tools/settings/_components/SettingRow";
import AppMainNav from "@/app/AppMainNav";
import { AssistantFooter } from "@/app/chat/AssistantFooter";
import { AssistantTurn } from "@/app/chat/AssistantTurn";
import { BotChip } from "@/lib/bots/BotChip";
import { BotSelect } from "@/lib/bots/BotSelect";
import ClaudeToolCallCard from "@/app/chat/ClaudeToolCallCard";
import StandaloneComposer from "@/app/chat/StandaloneComposer";
import { UserMessage } from "@/app/chat/UserMessage";
import { Switch } from "@/lib/ui/Switch";
import { canonicalMessageAuthor, messageAuthorFromBotProfile, messageAuthorPalette } from "@/app/chat/messageAuthor";
import { ChatStreamProvider } from "@/app/chat/stream/ChatStreamContext";
import { runtimeSettingsKey } from "@/app/tools/runtimeSettings";
import { SampleUsageContext } from "@/app/chat/usage/liveTurnUsage";
import { SampleDraftContext } from "@/app/chat/useChatUiStore";
import { useBotColors } from "@/lib/bots/useBotColors";
import type { Message } from "@/app/chat/useChatStore";
import { useViewerAuthor, viewerAuthorQueryKey } from "@/app/chat/useViewerAuthor";
import { SpotlightProvider } from "@/app/spotlight/SpotlightContext";
import { useAppStore } from "@/lib/useAppStore";
import { VoiceCallProvider } from "@/app/VoiceCallContext";
import { INSTALL_CAPABILITIES_QUERY_KEY } from "@/app/installCapabilitiesQuery";
import { VoiceCapabilityProvider } from "@/app/VoiceCapability";
import { getPalette } from "@/lib/botColorUtils";
import { drawAsPhone } from "@/lib/drawAsPhone";
import { NAVIGATION_QUERY_KEY } from "@/lib/navigation/client";
import { PreferencesContext, type usePreferences } from "@/lib/preferences";
import { Badge, type BadgeTone } from "@/lib/ui/Badge";
import { Button } from "@/lib/ui/Button";
import { Select } from "@/lib/ui/Select";
import { BOTS_QUERY_KEY, useBots } from "@/lib/useBots";
import { type MockupTag, type RenderTag } from "./expand";
import { PageFrames } from "./PageFrames";

type Draw = (tag: MockupTag) => ReactNode;

/** JSON when it parses, else the text itself: tools return both. */
function value(text: string | undefined): unknown {
  if (!text?.trim()) return null;
  try { return JSON.parse(text); } catch { return text; }
}

const noop = () => {};
/** Drawn once, never re-rendered, so the time of drawing is the message's time. */
const now = () => Date.now();
const IDLE = { isStreaming: false, startedAt: null };

/** HTML boolean attributes: `on`, `on=""` and `on="true"` are set, `on="false"` isn't. */
const flag = (text: string | undefined) => text !== undefined && text !== "false";

/** One of a component's own values; a typo gets a note naming the choices. */
function choice<const T extends string>(name: string, text: string | undefined, values: readonly T[], fallback: NoInfer<T>): T {
  if (!text) return fallback;
  if ((values as readonly string[]).includes(text)) return text as T;
  throw new Error(`${name}="${text}" isn't one of ${values.join(", ")}`);
}

/** `context="84k of 200k"`: what the composer's ring shows. Without it there is no ring, as before a first reply. */
function sampleUsage(text: string | undefined) {
  if (!text) return null;
  const match = /^([\d.]+)([km]?)\s+of\s+([\d.]+)([km]?)$/i.exec(text.trim());
  const count = (digits: string, unit: string) => Math.round(Number(digits) * ({ k: 1e3, m: 1e6 }[unit.toLowerCase()] ?? 1));
  const used = match ? count(match[1], match[2]) : 0;
  const limit = match ? count(match[3], match[4]) : 0;
  if (!(used > 0 && limit > 0)) throw new Error(`context="${text}" should read like "84k of 200k"`);
  return { usage: { input_tokens: used, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0, context_window: limit } };
}

function useBot(slug: string) {
  const bot = useBots().bots.find((entry) => entry.slug === slug.toLowerCase());
  return bot ?? { slug: slug.toLowerCase(), name: slug };
}

function Chip({ attrs }: MockupTag) {
  const bot = useBot(attrs.bot || "bot");
  return (
    <BotChip name={attrs.name || bot.name} palette={getPalette(useBotColors(), bot.display_color ?? bot.color)}
      avatar={bot.avatar} avatarRender={bot.avatar_render} inTurn={flag(attrs["in-turn"])}
      size={choice("size", attrs.size, ["xs", "sm", "md", "inline", "row", "card", "hero"], "sm")}
      variant={choice("variant", attrs.variant, ["tint", "outline", "solid", "plain"], "tint")} />
  );
}

function BotMessage({ attrs, text }: MockupTag) {
  const author = messageAuthorFromBotProfile(attrs.from, useBot(attrs.from));
  const palette = messageAuthorPalette(author, useBotColors());
  const streaming = flag(attrs.streaming);
  const message: Message = {
    id: "mockup", role: "assistant", content: text, author, model: attrs.model, timestamp: now(),
  };
  return (
    <AssistantTurn content={text} calls={[]} streaming={streaming} botId={author.entityId} author={author} palette={palette}
      footer={<AssistantFooter message={message} streamState={{ ...IDLE, isStreaming: streaming }} selectedBot={author.entityId ?? ""}
        onDelete={noop} turnDurationMs={Number(attrs.seconds || 4) * 1000} liveQuota={false} />} />
  );
}

function OwnMessage({ text }: MockupTag) {
  const user = useAppStore.getState().selectedUser ?? "";
  const author = useViewerAuthor(user) ?? canonicalMessageAuthor("user", user || "you");
  return (
    <UserMessage author={author} palette={messageAuthorPalette(author, useBotColors())} isSelf isOutgoing streamState={IDLE}
      message={{ id: "mockup", role: "user", content: text, author, timestamp: now(), animate: false }}
      onDelete={noop} />
  );
}

function Picker({ attrs }: MockupTag) {
  const { bots } = useBots();
  const size = choice("size", attrs.size, ["sm", "md"], "md");
  if (attrs.bot !== undefined) {
    return <BotSelect bots={bots} value={attrs.bot} onChange={noop} size={size} disabled={flag(attrs.disabled)} placeholder={attrs.placeholder} />;
  }
  const options = (attrs.options || attrs.value || "").split("|").map((label) => label.trim()).filter(Boolean);
  return (
    <Select value={attrs.value ?? options[0] ?? ""} onChange={noop} options={options.map((label) => ({ value: label, label }))}
      size={size} placeholder={attrs.placeholder} disabled={flag(attrs.disabled)} error={flag(attrs.error)} ariaLabel={attrs.label} />
  );
}

const TAGS: Record<string, Draw> = {
  "bh-page": ({ attrs, states }) => <PageFrames title={attrs.title} note={attrs.note} only={attrs.only} states={states ?? []} />,
  "bh-top-bar": () => <AppMainNav />,
  "bh-composer": ({ attrs, text }) => (
    <SampleDraftContext.Provider value={text}>
      <SampleUsageContext.Provider value={sampleUsage(attrs.context)}>
        <StandaloneComposer selectedBot={(attrs.bot || "").toLowerCase()} selectedUser={useAppStore.getState().selectedUser} />
      </SampleUsageContext.Provider>
    </SampleDraftContext.Provider>
  ),
  // The transcript's container, so the message lays out for the width it is drawn at.
  "bh-message": (tag) => (
    <div className="@container/messages">
      {!tag.attrs.from || tag.attrs.from === "user" ? <OwnMessage {...tag} /> : <BotMessage {...tag} />}
    </div>
  ),
  "bh-bot-chip": (tag) => <Chip {...tag} />,
  "bh-select": (tag) => <Picker {...tag} />,
  "bh-row": ({ attrs, slot }) => (
    <SettingRow label={attrs.label ?? ""} description={attrs.description} warning={attrs.warning}>{slot}</SettingRow>
  ),
  "bh-switch": ({ attrs }) => <Switch words label={attrs.label ?? ""} on={flag(attrs.on)} onChange={noop} />,
  "bh-button": ({ attrs, slot }) => (
    <Button variant={choice("variant", attrs.variant, ["primary", "secondary", "ghost", "danger", "warning", "accent", "icon"], "secondary")}
      size={choice("size", attrs.size, ["sm", "md", "lg"], "md")} loading={flag(attrs.loading)} disabled={flag(attrs.disabled)}>{slot}</Button>
  ),
  "bh-badge": ({ attrs, slot }) => (
    <Badge tone={choice<BadgeTone>("tone", attrs.tone, ["good", "warn", "bad", "neutral", "stale", "info"], "neutral")}
      size={choice("size", attrs.size, ["sm", "md"], "sm")}>{slot}</Badge>
  ),
  "bh-tool-card": ({ attrs, text }) => {
    const failed = attrs.status === "failed";
    const running = attrs.status === "running";
    const args = attrs.args ? value(attrs.args) : attrs.command ? { command: attrs.command } : attrs.file ? { file_path: attrs.file } : {};
    return (
      <ClaudeToolCallCard
        defaultExpanded={attrs.view === "expanded"}
        groupViewLevel={attrs.view === "expanded" || attrs.view === "minimal" ? attrs.view : "preview"}
        call={{
          key: "mockup", turnId: "mockup", messageId: "mockup", index: 0, iteration: 1, createdAt: new Date().toISOString(),
          name: attrs.tool || "Bash", arguments: args, result: running ? null : value(text),
          status: running ? "pending" : "completed", error: failed,
          durationMs: attrs.seconds ? Number(attrs.seconds) * 1000 : undefined,
        }}
      />
    );
  },
};

export const MOCKUP_TAG_NAMES = Object.keys(TAGS);

/** What the app already loaded that the components show: bots, colors, the menu, the viewer. */
const seedKeys = () => [
  BOTS_QUERY_KEY, NAVIGATION_QUERY_KEY, ["bot-colors"], ["repos", "tracked"], ["available-users"], INSTALL_CAPABILITIES_QUERY_KEY,
  viewerAuthorQueryKey(useAppStore.getState().selectedUser ?? ""),
];

/**
 * Draws tags with the data the app already has, so real bots get their real
 * icon and color and the menu is the viewer's own. Effects never run in a static
 * drawing: nothing is fetched, and the throwaway query client keeps the rest of
 * the app's cache out of the page.
 */
export function createRenderTag(app: QueryClient, preferences: ReturnType<typeof usePreferences> | null = null): RenderTag {
  return (tag) => {
    const draw = Object.hasOwn(TAGS, tag.name) ? TAGS[tag.name] : null;
    if (!draw) return null;
    const client = new QueryClient();
    for (const key of seedKeys()) {
      const data = app.getQueryData(key);
      if (data !== undefined) client.setQueryData(key, data);
    }
    // The composer's history button; settings not loaded yet show their defaults, not "off".
    const bot = runtimeSettingsKey({ type: "bot", slug: (tag.attrs.bot || "").toLowerCase() });
    client.setQueryData(bot, app.getQueryData(bot) ?? { settings: [] });
    try {
      return drawAsPhone(!!tag.phone, () => renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[tag.attrs.route || "/"]}>
            <PreferencesContext.Provider value={preferences}>
              <VoiceCallProvider>
                <VoiceCapabilityProvider>
                  <ChatStreamProvider>
                    <SpotlightProvider>{draw(tag)}</SpotlightProvider>
                  </ChatStreamProvider>
                </VoiceCapabilityProvider>
              </VoiceCallProvider>
            </PreferencesContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      ));
    } finally {
      client.clear();
    }
  };
}
