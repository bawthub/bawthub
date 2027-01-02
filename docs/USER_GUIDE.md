# User guide

How to get around BawtHub once it's running. To install, update or remove it, see [Installing, updating and removing](INSTALL.md). To see what leaves your computer and how to stop it, see [Privacy and outside services](PRIVACY.md). For what bots can reach and what protects your keys, see [How BawtHub protects your computer and your keys](SECURITY_DESIGN.md).

## Finding your way around

The menu has these sections. Open the arrow beside a section to see its pages.

| Section | What it's for |
| --- | --- |
| **Home** | Shortcuts to the pages you use most |
| **Chat** | Talk to your bots, by text or voice, and look back through past conversations |
| **Tasks** | Work you've given your bots: what's queued, in progress or waiting for you |
| **Repos** | Your code, and the changes your bots made to it |
| **Media** | Make images and videos, find the ones you saved, and open what bots made for you in Playground |
| **Bots** | Create bots and change their model, instructions, tags, skills and memory |
| **Ops** | Approvals, schedules, account limits and the health of your install |
| **Settings** | Your account, models, connections, voices, look and updates |

To rearrange Home, press **Edit** at the top of it: you can move, resize or hide each section there. Change the menu and Home's shortcut tiles in **Settings › Navigation**.

To jump to any page, conversation, project or message, press **Ctrl+K** (**⌘K** on a Mac) or use the search button at the top.

## Chat

Pick a bot, type and press **Enter**. **Shift+Enter** starts a new line.

- **Photos and files:** use the attach button beside the message box. Bots can read PDF, Word (.docx), Excel (.xlsx), CSV, text and code files. [What to know about documents](#documents).
- **Commands:** type `/` to see what's available, or read [the full list](#commands).
- **A tour:** say "show me around" or type `/tour`, any day. The bot shows you BawtHub while it does a real job of yours.
- **Everything else:** the **Menu** button by the message box holds the model picker, voice, scheduled messages, the bot's color and **Edit bot**.

**While a bot is working** you can keep typing. Your message reaches it partway through, so you can correct its course. To hold a message until the bot finishes, or to stop it and take over, right-click **Send** (long-press on a phone) and choose **Send after this turn** or **Interrupt now**. Some bots can't take a message mid-reply; theirs waits its turn. Until a held message goes, you can **Edit** it, **Send now** or choose **Cancel delivery**.

**Conversations:** press **Menu › Chats** to go back to an earlier conversation or start another.

**Private chats:** press **Menu › Private**, or type `/private`. The bar above the message box says **Private** while you're in one. It isn't saved to your history and is gone when you leave it. To leave, choose **End private chat** in that bar.

**More you can do in a chat**

- **Ask something on the side:** **Menu › Side chat** lets you ask the bot something separate while it keeps working on your main conversation. Choose **End side chat** when you're done.
- **Try a different direction:** **Fork from here**, under any message, starts a new conversation from that point. The original stays as it was.
- **See two chats at once:** right-click a bot in the bot list and choose **Add pane**. Your current chat stays open beside it.
- **Message another bot from here:** type `/msg` and pick one bot, or all of them. You stay in this chat. **Interrupt now** tries to stop each busy bot's current step. Check the results to see which bots have to wait. Before a restart, wait for each bot to say its work is saved.
- **Save a prompt you use a lot:** type `/` and choose **New command…** to give it a name you can type instead.
- **Give a bot a password safely:** ask it to request the password with its form. What you enter is stored encrypted and stays out of the chat. A bot can use it in a command only while [computer access](INSTALL.md#what-bots-can-reach) is on, and then any of your bots can read it. An admin can add, show, change or delete these in **Settings › Bot secrets**.

### Commands

Type `/` in the message box, then keep typing to narrow the list. Pick a command with the arrow keys and **Enter**, or press it. Words in brackets are optional.

| Command | What it does |
| --- | --- |
| `/new [history to keep]` | Starts a new chat. Add `1h`, `7d` or `30k` tokens to carry that much history over |
| `/side [question]` | Starts a side chat, and asks your question there if you typed one |
| `/chats` | Opens your conversations |
| `/private` | Starts a private chat |
| `/compact [what to keep]` | Shortens the conversation to free up space (Claude Code bots) |
| `/model` | Changes the bot's model |
| `/effort` | Changes how much the bot thinks before it answers |
| `/persona` | Switches or edits personas |
| `/call` | Starts a voice call |
| `/speak` | Turns reading replies aloud on or off |
| `/voice` | Chooses the bot's voice |
| `/schedule [message]` | Schedules a message |
| `/wakeups` | Shows when this bot is due to run next |
| `/memory` | Opens the bot's working memory |
| `/limits` | Shows balances and subscription limits |
| `/tour` | Has the bot show you around while it does a real job for you |
| `/tail` | Brings your last messages back to the bot's attention |
| `/recap` | Has the bot summarize recent history |
| `/fwd <bot> <N>` | Forwards your last N messages to another bot |
| `/msg <bot> <message>` | Messages another bot from this chat. `/m` works too |
| `/all [message]` | Messages several bots at once |
| `/quiet` | Stops everything being read aloud |
| `/feedback [text]` | Sends feedback about the page you're on |

A command that can't run in this chat is dimmed and says why. If you save a command of your own with one of these names, yours is the one that runs.

**Tool cards** show each thing a bot did, such as reading a file or running a command. Open one for the details.

### Documents

Attach a document to a message and ask about it, such as *"What does this lease say about pets?"* Each file can be up to 100 MB.

- **PDFs need real text.** If you can't select the words in it, it's a scan, and chat bots can't read it. Attach pictures of the pages instead, to a bot whose model can see images.
- **Not supported:** PowerPoint, the older .doc and .xls formats, and files locked with a password. Save them as PDF, .docx or .xlsx without a password first.
- **Long files:** a chat bot gets the first part with your message and can read further while it answers. Say which section matters if you know.

There's no shared document library that bots search by themselves. Attach the file to the message where you want it used.

## Voice

- **Dictate:** press the microphone in the message box and talk. Your words appear as text you can edit before sending. To have them sent when you stop talking, turn on **Send after I stop speaking** in the chat **Menu**, under **Settings › Voice**. You get 3 seconds to cancel. The phone app may need an update first; the switch tells you.
- **Call:** press **Start voice call** to have a spoken conversation. **Mute** and **End call** are in the call controls. You can also just ask: say "put Sam on" to move the call to your bot named Sam, "turn it down", or "hang up".
- **Read replies aloud:** turn on spoken replies in the chat **Menu**.

- **Have a bot call you:** ask *"Call me at 5"* or *"Call me now"*. Your phone rings like a phone call, and answering puts you on a call with that bot. It needs [the phone app](#on-your-phone) with notifications turned on.

Choose a bot's voice in **Edit bot**, and listen to the choices in **Settings › Voices**. You can also ask the bot for a different one, such as *"a British man"*. It picks from the voices that work on your install.

**To hear a short version on calls** instead of the whole reply, change **Who speaks** in the call settings, or **Live calls** in **Edit bot**. On a call, say "Turn Narrator on" for short replies, or "Turn Narrator off" to hear the full reply. If the change is saved, it applies to everyone who calls this bot. The full reply is still in the chat.

- **Narrator** tells you the short version in the bot's own voice, and says what the bot is doing while it works. It needs a small, fast model. With an API key that offers Claude Haiku, such as Anthropic's, BawtHub uses that unless the bot is private or runs on a local model. Then you choose one.
- **OpenAI Narrator** is a separate voice and needs an OpenAI API key.

[What each one is sent](PRIVACY.md#call-narrators).

**If the microphone doesn't work:** browsers only allow it on an `https://` address or on `localhost`. Open BawtHub at its `https://` address, and check that your browser has permission to use the microphone. If voice was left out when you installed, turn it on with the installer's [Change settings](INSTALL.md#update-change-settings-or-remove).

## Models and bots

**Add a model** in **Settings › Models › Add model**. Connect a subscription, an API key or a local model server there first if you haven't already. With Ollama, the search there also finds models you don't have yet, in Ollama's library and on Hugging Face, and downloads the one you pick. You can paste a Hugging Face link too.

**Add a bot** in **Bots › New Bot**. Give it a name, say what it should do and choose its model. **Write the prompt for me** turns your description into a full prompt, and **Undo** brings your words back. Everything else is already set and waits under **Advanced**, where **Runs as** decides what kind of bot it is:

- **Chat** bots talk, and can use the tools you allow.
- **Claude Code** and **Codex** bots are agents. They can also take on tasks, work with files and run commands, in [a space of their own](INSTALL.md#what-bots-can-reach) unless you let them use your computer.

To change a bot later, open it in **Bots**, or choose **Edit bot** from the chat menu.

**Give a bot a 3D look** on the **Avatar** page: pick the bot, press **Change look**, choose a character and press **Use this look**. **Add your own** takes a `.vrm` or `.glb` file. You can also attach a `.vrm` file in chat and say *"make this your avatar"*. Each bot keeps its own look.

**See what a bot remembers** in **Bots › Memory**. Memory is on for chat bots from the start: they go over the day's chats each night and keep what matters about you. A chat bot whose model uses a subscription sign-in only remembers what you ask it to. You can edit, mute or forget any of it.

### Keep working when a subscription runs out

Give a Claude Code bot a fallback model, and when its subscription hits its limit partway through a reply, it carries on with the fallback in the same conversation. Its next reply tries the main model first, so it goes back by itself once your limit resets.

1. **Add somewhere to fall back to.** For a second Claude subscription, open **Settings › Models › Anthropic › Accounts**, choose **Add Claude subscription**, then **Connect** on the new account. An Anthropic API key works too, and is billed as you use it.
2. **Choose it for the bot.** Open the bot in **Bots**, go to its **Model** tab and set **Fallback model** to a Claude model on that other account or key. Do this for each bot you want covered. A Claude Code bot whose main model comes from another provider, such as GPT, has no fallback to choose.

The fallback only steps in when a limit is used up, not when a provider is down or you've been signed out. To see how much you have left, press **Alt+L** (**⌥L** on a Mac) on any page.

**Keep several API keys for one provider**, each with its own name and balance: open the provider in **Settings › Models** and choose **Add key**. Then choose which one each bot uses.

## Tasks

Ask a bot in chat to take something on, or add it yourself with **New task** in **Tasks › Projects & Tasks**. Say what you want, choose **Who works on it** and select **Create and start**. The bot starts right away if it's free, or after its current task. A task with no bot waits under **To do**.

**Tasks › Board** shows everything by status. Two are worth watching:

- **Needs you:** the bot needs you to do or decide something. The card says what.
- **Blocked & bugs:** the bot can't go on, or something is broken. It only shows when there's a card in it.

**Review** holds finished work that still has to be checked.

Use a project to group related tasks. Its **Context Prompt** tells bots what they should know before working on any of them. You can also put labels on a card. Click a label to see every card that has it.

## Repos

1. Select **Add repository** in **Repos**.
2. Choose **Clone from URL** and paste the address, or **Browse folders** to pick one that's already there.
3. Ask an agent bot to work on it. This needs [computer access](INSTALL.md#what-bots-can-reach), because the bots' own space doesn't include repositories you added.
4. Look over the changes in **Repos › Changes**.
5. Select the files you want and choose **Commit selected**. You see the request first, then pick the bot that makes the commit.

**A project a bot starts or clones itself** shows up in **Repos** on its own, with the bot's changes. A new project or a public repository works this way even with computer access off.

**For a private GitHub repository**, connect GitHub first in **Settings › Integrations**, under **Code hosting**. If it asks for a token, create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens) for just the repositories you want, with **Contents** set to **Read**, or **Read and write** if bots should push. Don't put a token in the repository address.

## Approvals

Bots run most actions without asking. On a new install they stop and ask before riskier commands such as deleting folders, using `sudo`, force-pushing to a main branch, dropping database tables or running a script straight from the internet.

Requests wait in **Ops › Approvals**. Change what needs your OK under **Rules** there: each rule allows an action, blocks it or asks you first.

BawtHub is built for bots that can [use your computer](INSTALL.md#what-bots-can-reach), and we prefer it that way. These rules help keep them in check while they do. A new install starts with computer access off until an admin turns it on in **Settings › Computer access**.

Rules are a safety net, not a wall. With access on, agent bots can change anything on the computer that you can, so only give them work you'd trust them with. [How BawtHub protects your computer and your keys](SECURITY_DESIGN.md) says what works with access on and off, how it has gone for us, and what isn't protected.

## Schedules

**Ops › Schedules › New schedule** sends a bot a message later, once or on repeat. For a one-off reminder, use **Schedule** in the chat menu or just ask a bot: *"Remind me at 4 to call the dentist."* What's next shows on Home under **Coming up**.

**For a daily news report**, type `/start` in a chat, choose **Daily report** and pick or type a topic. It lists the sources the report will search and which of them cost money. **Ops › Reports** keeps the last 7 days of reports, with what each one cost.

## Monitors

BawtHub can watch things for you, such as a NAS, a website or a nightly backup, and tell you when one stops working. Only an admin can add or change monitors.

The easy way is to ask an agent bot: *"Watch my NAS at http://192.168.1.20:5000 and message me if it goes down."*

To do it yourself, open **Ops › System**, choose **Edit monitors**, then **Add check**. The main kinds are:

| Kind | What it watches |
| --- | --- |
| **HTTP endpoint** | A web address. It should answer without an error. For a device, use the address of its web page |
| **Heartbeat** | A job that reports in each time it finishes, such as a backup. You're told when it goes quiet |
| **Compose service** | A Docker Compose service on the computer BawtHub runs on |

The accounts your bots sign in to are watched already.

For a heartbeat, save it, then press the key button beside it to get its address. Have your job send a POST request there each time it succeeds. The address is shown only once, and anyone who has it can report in for that job, so keep it private.

**When something goes down**, it shows in the bell. If you leave **Critical** on, it also shows on Home and marks the whole system as down, so turn it off for things BawtHub doesn't need.

**To have a bot look into it**, set **When it goes down, wake** to an agent bot. It gets the error and your **Runbook**, which is where you say what to check and whether to message you. A monitor doesn't send a phone notification by itself, but the bot can.

**Muted until** and **Weekly maintenance** are for planned work. The monitor keeps running and stays on this page, marked **Muted**, but a failure doesn't wake a bot or show in the bell or on Home until the quiet time ends.

## Connections

- **Other tools:** add an MCP server in **Settings › MCP servers**, then choose which bots can use it.
- **Email:** ask a bot to *"connect my email"*. It shows a form for an app password, which you make at your mail provider, and checks that it works. You can also use **Settings › Integrations**. Only an admin can connect a mailbox.
- **Calendar:** **Settings › Integrations › Calendar** connects one calendar through its private link, with steps for Google Calendar and Outlook. Bots can then tell you what's on or include it in a scheduled summary. They can't add or change events. Only an admin can connect it, and anyone who has the link can read the calendar, so don't paste it in chat.
- **Search accounts:** **Settings › Search**.
- **GitHub:** **Settings › Integrations**, under **Code hosting**.
- **This computer:** **Settings › Computer access** lets bots work on the computer BawtHub runs on, or stops them. Much of what BawtHub is for [needs it on](SECURITY_DESIGN.md#on-or-off).
- **Other computers:** **Settings › Host access** lets bots work on another computer over SSH.
- **Helper PCs:** **Settings › Helper PCs** shows the other computers that run code tests, each with a switch for new work and its own limits.

## On your phone

Open BawtHub's `https://` address in your phone's browser while you're on the same network. For Android there's also an app: **Settings › Phone app**, then **Download for Android**.

An address ending in `.bawthub.net` comes from a BawtHub service that runs on Cloudflare. Your chats don't go through it, but it makes the name and your computer's network address public. See [what it sees and how to stop](INSTALL.md#the-free-https-address).

### Away from home

BawtHub's address only opens on your home network. To use it anywhere, connect your phone through a VPN to your home. You keep the same address, sign-in, chats and calls.

**Already have one?** WireGuard, your router's VPN or Tailscale will do. With it on and your phone's Wi-Fi off, open **Settings › Phone app › Away from home** and choose **Check my VPN**.

**Need one?** Use [Tailscale](https://tailscale.com/download), a separate app that's free for personal use. When BawtHub runs on Linux, a bot can do the computer's part: in **Settings › Phone app › Away from home**, ask your bot to set up Tailscale. You allow computer access, sign in to Tailscale, approve one address and install Tailscale on your phone. The page shows each step.

On Windows or a Mac, or to do it yourself, choose **Set it up myself** there, or follow the steps below.

Use a personal Tailscale network that only you belong to. By default, other people on a shared Tailscale network can reach this computer too. Reaching it doesn't sign them in to BawtHub, but they can open its sign-in page.

**New to Tailscale?** It may ask a few questions when you sign up. An account made with your own domain's email, even through Google, can start on a 14-day business trial. To switch to the free plan, open **Settings › Billing › Choose a plan** on Tailscale's website, pick **Personal ($0)** and confirm it's for non-commercial use.

You need an `https://` address that already works on your phone at home. If you don't have one, **Settings › Phone app** shows how to get it.

**On the BawtHub computer**

1. Install [Tailscale](https://tailscale.com/download) and sign in. On Windows, install it in Windows itself, not in the BawtHub Linux terminal.
2. Open **PowerShell** from the Start menu on Windows, or **Terminal** on a Mac or Linux.
3. Find the computer's home address. Type `ping`, a space, then the name in your BawtHub address: leave out `https://` and anything after the name, such as `:8443`. For `https://hub.bawthub.net`, type this and press **Enter**:

   ```
   ping hub.bawthub.net
   ```

   Copy the dotted number next to the name on the first line, such as `192.168.1.20`, without its brackets. Press **Ctrl+C** if it keeps going. If no number appears, stop here: check the name and that BawtHub opens at that address on this computer. Don't use the example number.
4. Share only that address. In your computer's command, replace `192.168.1.20` with your number, keep the `/32` right after it, and press **Enter**:

   | Computer | Command |
   | --- | --- |
   | Windows | `tailscale set --advertise-routes=192.168.1.20/32` |
   | Mac | `/Applications/Tailscale.app/Contents/MacOS/Tailscale set --advertise-routes=192.168.1.20/32` |
   | Linux | `sudo tailscale set --advertise-routes=192.168.1.20/32` |

5. Open [Machines](https://console.tailscale.com/admin/machines) on Tailscale's website and select this computer. Under **Subnets**, choose **Review**, tick only the number you just shared, ending in `/32`, and choose **Save**. It doesn't work until you do this.
6. On Windows, right-click the Tailscale icon by the clock and turn on **Preferences › Run unattended**, so it works when nobody is signed in to the PC.

**On your phone**

1. Install Tailscale from the App Store or Google Play, sign in with the same account, and allow the VPN when the phone asks.
2. While still on Wi-Fi, open **Settings › Phone app › Away from home** in BawtHub. Turn Wi-Fi off, then run the test there.

**Good to know**

- If a bot set it up, `bh away status` in a terminal shows how it is doing and `bh away stop` turns it off. If you also turned on computer access for this, it stays on for all bots until you turn it off in **Settings › Computer access**.
- The computer has to be on, awake and online, and Tailscale has to be on at both ends. On a Mac, stay signed in too.
- If it works at home but stops working away, your router may have given the computer a new number. Repeat steps 2 to 5. To prevent it, reserve the computer's address in your router's settings.
- Tailscale asks you to sign in on the computer again after 180 days, and away access stops until you do. If you'd rather it didn't, open the computer's menu in **Machines** and choose **Disable key expiry**. This is optional.
- Don't open or forward a port for BawtHub on your router. That puts its sign-in page on the public internet, and this doesn't need it.

## From a terminal

The installer adds a `bh` command:

```bash
bh open           # open BawtHub in your browser
bh status         # is everything running?
bh chat "hello"   # talk to a bot
bh logs           # see what went wrong
bh update         # get the latest release
```

## Keyboard shortcuts

| Keys | What they do |
| --- | --- |
| **?** | Show all shortcuts |
| **Ctrl+K** / **⌘K** | Search |
| **Enter** | Go to the message box, or send your message |
| **Shift+Enter** | New line |
| **Alt+↑** / **Alt+↓** | Previous or next active bot |
| **Alt+L** / **⌥L** | See your limits and balances |
| **Ctrl+.** / **⌘.** | Stop reading aloud |

Set your own for opening pages in **Settings › Navigation › Shortcuts**.

## Delete your account

Open **Settings › Users**, choose yourself, then **Account › Delete my account**. It deletes your profile, chats and saved memories from your server, and can't be undone. Your bots, tasks, projects and existing backups stay. The window lists everything that goes and stays before you confirm. To remove BawtHub itself, see [uninstalling](INSTALL.md#update-change-settings-or-remove).

## If something isn't working

- **A bot doesn't answer:** check in **Settings › Models** that its provider is still connected, and in **Ops › Limits** that you haven't reached a limit.
- **Something looks down:** **Ops › Services** shows what's running.
- **You're behind on updates:** **Settings › Updates** shows the version you have and how to get the next one.
