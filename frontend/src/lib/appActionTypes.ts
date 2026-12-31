/**
 * What an app action is and what it may touch (TASK-4896). Types only, so the
 * definitions in `appActions.ts` stay importable by the Hono server.
 */

/** App-level popups an action can open; rendered by `AppActionHost`. */
export type SurfaceName = "message-bots" | "feedback" | "limits" | "wakeups" | "voice" | "working-memory";

/** The app, as an action sees it. */
export interface AppActionContext {
  /** Open a popup; `prefill` fills its text box. */
  open: (surface: SurfaceName, prefill?: string) => void;
  /** Open a popup, or close it when it is already open. */
  toggle: (surface: SurfaceName) => void;
  /** Open the next (1) or previous (-1) bot that is working or unread. */
  cycleBot: (step: 1 | -1) => void;
  stopPlayback: () => void;
}

/** One chat on screen: whose it is, what state it is in and what it can do. */
export interface ChatActionContext extends AppActionContext {
  /** The pane, unique among the chats on screen. */
  paneId: string;
  botId: string;
  userId: string | null;
  /** The opened conversation, or null in the bot's current chat. */
  conversationId: string | null;
  isAgentBot: boolean;
  /** The bot's runtime ("claude-code", "codex"); null or "default" for chat bots. */
  backend: string | null;
  isPrivate: boolean;
  /** Set when this chat can't open a side chat now. */
  sideUnavailable: string | null;
  /** Writing to the side chat, not Main. */
  onSide: boolean;
  /** Set when a call can't start here now. */
  callUnavailable: string | null;
  /** This chat has the voice controls at all. */
  hasVoice: boolean;
  /** The bot has a voice to speak with. */
  voiceSet: boolean;
  speakOn: boolean;
  /** This bot's kind keeps a working memory. */
  memoryApplies: boolean;
  /** This page has the persona switcher. */
  hasPersonas: boolean;
  openConversations: (botId?: string) => void;
  openPersonas: () => void;
  startPrivateChat: () => void;
  /** Start a side chat; with words, send them there. False when it didn't start. */
  startSide: (question: string) => Promise<boolean>;
  /** Start the current chat over, optionally keeping some history ("90m", "30k tokens"). False when it was refused. */
  newChat: (keep: string) => Promise<boolean | void>;
  /** Send words to this chat's bot. False when they weren't taken. */
  send: (text: string) => Promise<boolean | void>;
  startCall: () => void;
  toggleSpeak: () => void;
  /** Open the new-schedule form with this message; without one, the draft. */
  schedule: (message: string) => void;
  modelChoices: () => Promise<ActionChoice[] | string>;
  setModel: (value: string) => Promise<void>;
  effortChoices: () => Promise<ActionChoice[] | string>;
  setEffort: (value: string) => Promise<void>;
  /** Put the action's "/name " in the message box so its argument can be typed. The draft stays, below it. */
  writeCommand: (actionId: string) => void;
}

/** One value a `choice` argument offers. */
export interface ActionChoice {
  value: string;
  label: string;
  /** Other text that finds it, e.g. a model's id. */
  aliases?: readonly string[];
  /** Second line, e.g. which account a model runs on. */
  detail?: string;
  current?: boolean;
  /** Why it can't be picked. */
  unavailable?: string | null;
}

export interface ActionArg {
  /** Machine name, e.g. "bot". */
  name: string;
  /** Hint shown in the menu, e.g. "<bot>". */
  placeholder: string;
  required: boolean;
  /**
   * `text` (default) takes the words as typed. `choice` lists `options` to pick
   * from. `recipient` hands the box to the bot picker of `/msg`.
   */
  kind?: "text" | "choice" | "recipient";
  /** The values of a `choice`, or the reason there are none. */
  options?: (ctx: ChatActionContext) => Promise<ActionChoice[] | string>;
}

export interface ActionCommand {
  /** Typed after "/". */
  name: string;
  aliases?: readonly string[];
  args?: readonly ActionArg[];
  /** A prompt command: this text goes to the bot, with the typed arguments after it. */
  template?: string;
}

export interface ActionArgs {
  /** The words after the command name. */
  text: string;
  /** The picked value of a `choice` argument. */
  choice?: string;
}

/** False means it didn't happen, so typed words go back in the box. */
export type ActionResult = void | Promise<boolean | void>;

interface AppActionBase {
  id: string;
  label: string;
  /** For the Menu's narrow tiles; defaults to `label`. */
  shortLabel?: string;
  description: string;
  /** Lucide icon name; a key of `ICONS` in slashCommands.ts. */
  icon: string;
  /** Icon colour class. */
  color: string;
  /** Other words Search finds it by. */
  keywords?: readonly string[];
  /** Path prefixes where its shortcut is live; omitted = everywhere. Keeps a
   *  chat-only chord free for a page that uses the same keys (TASK-2928). */
  routePrefixes?: readonly string[];
  /** Its slash command; omitted = none. */
  command?: ActionCommand;
}

export type AppActionDefinition =
  | (AppActionBase & {
      scope: "app";
      unavailable?: (ctx: AppActionContext) => string | null;
      run: (ctx: AppActionContext, args: ActionArgs) => ActionResult;
    })
  | (AppActionBase & {
      scope: "chat";
      unavailable?: (ctx: ChatActionContext) => string | null;
      run: (ctx: ChatActionContext, args: ActionArgs) => ActionResult;
    });
