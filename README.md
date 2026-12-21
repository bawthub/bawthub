# BawtHub

BawtHub is a web UI for AI chat and coding agents that you host yourself. It runs on your own machine, and you use it from any browser, including your phone. It works with the AI subscriptions you already pay for, and you can move a conversation to a different provider partway through without losing anything.

Most of the work has gone into agents. BawtHub runs Claude Code, through Anthropic's Claude Agent SDK, and Codex, and it shows you what they're actually doing. Tool calls, file edits, approvals and token counts each get their own place on screen instead of scrolling by as text. A proxy layer lets Claude Code run on other providers' models too. It handles the ways each provider differs on tools, reasoning and streaming, so an agent on GLM or GPT works the same as one on Claude. Plain chatbots with no agent work too.

Everything gets stored in your own database, where your bots can search it and you can query it yourself. There's no telemetry and no account to sign up for. The only thing that leaves your machine is the request to the AI provider you chose.

## Install

### What you need

- **Docker:** [Docker Desktop](https://docs.docker.com/desktop/) on macOS, or Docker Engine with Compose v2 on Linux. Give Docker at least 4 GB of memory; below that, voice replies start off.
- **Disk and download time:** the first install pulls about 12 GB of images for chat and bots, or about 31 GB with voice replies and agent tools, so leave at least 15 GB free where Docker keeps images. Allow anywhere from a few minutes to an hour depending on your connection.
- **Windows:** nothing to set up first. The install line sets up WSL 2, its own Linux system and Docker Engine itself, after one list of what it will do and one administrator prompt.
- A Claude or ChatGPT subscription to sign in with, or a provider API key, for your first bot.

### Install line

**macOS or Linux** (Terminal):

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | bash
```

**Windows** (PowerShell):

```powershell
irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1 | iex
```

Everything comes from this repository's GitHub releases. The installer checks the release's signature before it changes anything, then sets up BawtHub in `~/bawthub` and pulls its images by signed digest. On Windows it first sets up WSL 2, a Linux system for BawtHub and Docker Engine (plus NVIDIA GPU support when there is a card), adds a startup task so BawtHub runs from boot with nobody signed in, then runs the same installer inside WSL.

When it finishes, open the address it prints (normally `http://localhost:3000`) and use the one-time setup link from the terminal.

### First steps

1. Create your administrator account with the setup link.
2. Sign in with your Claude or ChatGPT subscription, or enter a provider API key.
3. Add a model, name your first bot and send it a message.

## What it does

- **Subscriptions:** sign in with Claude (Pro or Max) or ChatGPT (Plus or Pro), or use a Z.AI GLM Coding Plan or Kimi For Coding key. API keys work for Anthropic, OpenAI, xAI, OpenRouter and Moonshot. Local models work through Ollama or llama.cpp.
- **Repos:** clone a repo, let agents work in separate worktrees, then review the changes and commit from the browser.
- **Multiple bots:** each one has its own model, personality and memory. They can hand work to each other.
- **Task board:** what each bot is working on, what's waiting on you, and what's done.
- **Voice:** talk to your bots or dictate into the message box. Speech recognition and speech both run on your own hardware.
- **Tools:** connect MCP servers and pick which bots get each one. Web search and a browser are built in.

## See what your agents are doing

Every tool call gets its own card: what it did, how long it took, what it cost in tokens and which model ran it. Open one to see the exact change.

<img src="docs/images/tool-cards.png" width="720" alt="Tool cards from a bot working in the BawtHub repo: a Read opened to the file it returned and an Edit showing its diff, each with timing and token counts">

## You always know what you're using

You don't have to go hunting for a usage page to know where you stand. Tap the token count under any reply to see exactly what's filling the context. Each tool call shows what it cost, and the heavy ones get flagged.

After every turn, the quota for that provider refreshes, so you see how much of your plan is left before you hit the limit, not after.

<p>
  <img src="docs/images/context-breakdown.png" width="300" alt="Context breakdown popup for a reply: what fills the context, cache use and turn totals">
  <img src="docs/images/provider-quota.png" width="300" alt="Provider usage popup from a reply: the model, how much of the weekly quota is used and when it resets">
</p>

## Continuity that runs itself

When your agents work for hours without you watching, you can't be the one deciding when a session resets or what it forgets. BawtHub handles that with several pieces working together, because no single one is enough. Summaries alone lose detail, and raw history alone fills the context.

- **Recent messages stay word for word.** Your last few exchanges are never trimmed.
- **Older stretches become summaries.** These are written in the background when a conversation goes quiet, so a reset never stops to compact and never spends extra time or tokens doing it.
- **Old details on request.** When a bot needs something from months back, a smaller model searches the full history and returns only the relevant quotes, with where each one came from.
- **Long turns compact themselves.** Auto-compact keeps a single long-running turn from hitting the wall.
- **You set the mix.** For each bot, choose more summaries and less history or the other way around, and cap each one.

A new session or a model switch picks up where the last one left off. You can leave for hours and come back fairly sure your agents weren't burning through your subscription. If you do see a spike, every turn and every tool call is stored, so you can go back and find exactly where the waste was, or audit what a bot actually did.

## A system prompt built for the moment

A bot's instructions aren't one fixed block of text. BawtHub keeps about 90 small prompts, each with one job, and puts the right ones together for each session and each turn:

- **Who the bot is:** its personality, its role tags (coder, reviewer, coordinator), who else is on the team and what they do, and the skills it needs, loaded in full.
- **Where it left off:** a briefing built from summaries and recent messages, plus its own working notes, so a new session starts from the current plan, not a blank page.
- **What just happened:** short notices appear only when they apply. Your last turn was cut off, so check what finished. You switched its model mid-conversation. A scheduled wake-up fired. An approval came back yes, no or with a reply. A message to another bot failed.
- **How you're talking to it:** voice mode gets answers meant to be heard, not read. A "too long, didn't read" request gets the short version.
- **The work behind the scenes:** summaries, history search and session titles each have their own prompt, tuned separately from the bot's.

Each prompt ships with a sensible default. You can change any of them, see what you changed, and reset it to the default. Instructions that stay the same go first and keep the exact same text from turn to turn, so the provider can reuse them from its cache and they cost you less.

## Approvals only where you want them

Most agent tools ask permission for everything, so you end up clicking yes all day or turning it off. BawtHub works the other way around: you decide which actions need your OK, down to regex rules on bash commands. The rest just runs. When something does need you, the bot doesn't sit and wait. It carries on with other work, and once you approve, the exact command it asked about runs.

## It runs itself

BawtHub can restart, update and repair its own services, behind the same approvals. You don't need to know how it all fits together. Your agents can see the whole system and use BawtHub's bundled skills to answer questions about it or fix it.

## Campus

Campus is a live map of your bots. Each one has its own house where it works, and you can watch tasks move between them as they hand work along.

<img src="docs/images/campus.png" width="720" alt="Campus: bots, their houses and the work moving between them">

## More

- [Installing, updating and removing](docs/INSTALL.md): updates, settings, uninstalling, release bundles and advanced options.
- [User guide](docs/USER_GUIDE.md)
- [Deployment guide](deploy/README.md)
- [License](LICENSE): PolyForm Noncommercial 1.0.0 (personal, non-commercial use only). The bundled BawtHub avatar models (BawtHubFemale, BawtHubMale and BawtHubWoman in `frontend/starter-avatars/`) are part of the project and covered by the same license.
