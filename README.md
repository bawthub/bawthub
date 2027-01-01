# BawtHub

**A local web UI for AI agents and chat**

<img src="docs/images/chat-with-avatar.webp" width="100%" alt="BawtHub on a desktop: a bot's live tool calls in the chat on the left, and its blue, furry 3D avatar on the right">

Run Claude Code on a local model, your Claude plan or an API key. Watch every tool call, and talk to your bots from your desktop or phone.

**[See every feature at bawthub.com](https://bawthub.com)** · [Install](#install) · [User guide](docs/USER_GUIDE.md)

## Features

- **Local models & plans:** run Claude Code on your own model through Ollama or llama.cpp, or use a Claude plan, ChatGPT plan or API key.
- **3D avatars & voice:** fast, high-quality speech to text with Moshi, voice cloning with Pocket TTS, and 3D avatars for your bots.
- **Desktop & mobile:** keep up to four bots side by side on a wide screen, then pick up the same chats on a phone.
- **Tools & logs:** commands, file edits and browser checks show up in the chat as they happen.
- **Chat & context:** each bot has one chat that keeps going.
- **Memory:** chat bots remember what matters about you, and you can read it, edit it or make them forget it. On a subscription sign-in, they remember only what you ask them to.
- **Documents:** attach a PDF, Word, Excel, CSV, text or code file and ask about it. [What bots can read](docs/USER_GUIDE.md#documents).
- **Bots & skills:** give a bot a name, a job and the instructions it needs.
- **Tasks & code:** bots can review each other's work on the task before it reaches you.
- **Usage & cost:** see what fills one reply, what one task used and what a whole week came to.
- **Permissions & health:** decide what needs your OK.
- **Files & media:** bots can send you a finished page, a file or a picture.
- **Appearance:** change the home page, the menu, the colors and the shortcuts.

## Install

Run one command. When it finishes, open the link it prints and make your account.

**Mac or Linux** (Terminal):

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | bash
```

**Windows** (PowerShell):

```powershell
irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1 | iex
```

### What you need

- **Mac:** [Docker Desktop](https://docs.docker.com/desktop/).
- **Linux:** Docker Engine with Compose v2.
- **Windows:** nothing to set up first. The script sets up WSL 2 and Docker for you, after one list of what it will do and one administrator prompt.
- **Memory:** give Docker at least 4 GB for chat and voice; below that, voice replies start off. If your bots will build and run apps, give it 10 GB.
- **Disk space:** the normal install, with voice and agent tools, takes about 31 GB. Chat and bots alone take about 12 GB. The download can take from a few minutes to an hour, depending on your connection.
- **A model for your first bot:** a Claude or ChatGPT subscription, a provider API key, or a local model through Ollama or llama.cpp, which you set up yourself.

BawtHub is a personal, always-on helper, built to use your computer the way you do, and that's how we'd rather you ran it. It isn't meant for a company environment that holds proprietary data. A new install starts with computer access off, so you decide first; until then, bots work in a separate space with files, a command line and the internet, but not your computer or home network. When you turn it on, they can run commands and use Docker there as you; on Windows, they currently get full administrator rights on the PC. [What each choice gives you, and what it risks](docs/SECURITY_DESIGN.md#on-or-off).

The installer checks the release's signature before it changes anything, and sets up BawtHub in `~/bawthub`.

[Installing, updating and removing](docs/INSTALL.md) has the settings and advanced options.

### First steps

1. Create your administrator account with the setup link.
2. Sign in with your Claude or ChatGPT subscription, enter a provider API key, or connect your local model server.
3. Add a model, name your first bot and send it a message.

## Run local models in Claude Code

It's built into BawtHub. Connect Ollama or llama.cpp, pick a model for a bot, and that bot runs in Claude Code on your own hardware. It can run commands, edit files and use its skills, with every step shown in the chat.

- There are no per-message charges for a local model, and your prompts go to your own model server.
- Move a Claude Code bot between Claude and a local model in the same chat. It keeps its session.
- Pick a model that supports tool calls. Speed and quality depend on the model and your hardware.

You can also sign in with a Claude or ChatGPT subscription, or add an API key. Each bot has its own model.

## See what the agent is doing

You don't have to take the bot's word for it. Each card has the reason, the exact command, what came back and how long it took. You can send another message while a bot is working, or stop it.

<img src="docs/images/tool-cards.png" width="720" alt="Tool cards from a bot working in the BawtHub repo: a Read opened to the file it returned and an Edit showing its diff, each with timing and token counts">

## Talk to a bot face to face

Choose a 3D avatar and a voice for each bot. The avatar's mouth moves as it speaks. Dictate a message, have replies read out, or start a hands-free call and interrupt by talking.

- **Moshi is our speech engine of choice.** Your words appear while you're still talking, about half a second behind you. It also gives your bots their voices, and it all runs on your own NVIDIA GPU. The installer offers it when it finds one with 12 GB of memory free.
- **No NVIDIA GPU?** Smaller speech models run on your processor instead. Your words appear later, and accuracy is lower.
- **Clone a voice with Pocket TTS.** Upload a short WAV recording, hear the cloned voice read a line, then give it to any bot. It runs on your processor, and the recording stays on your computer. To turn it on, an admin accepts the model's terms on Hugging Face and adds a free access token.
- **Use your own character.** Three models come with BawtHub, and you can add your own VRM or GLB files.

## One ongoing chat per bot

Each bot has one chat that keeps going. The agent sessions behind it change; the chat you scroll back through doesn't. When a coding agent's session is getting full, your next message starts a fresh one with your recent messages. You choose how much of the past a bot rereads, and see the token cost first.

## Hand out work and check the result

Give a task to a bot and it starts, or waits its turn if the bot is busy. The board shows what is waiting on you and what is moving without you, and each task shows the files it changed. Bots can message each other, hand over work and review it.

## See where the tokens go

When a bot gets slow or expensive, see what is taking up the room: tools, skills, messages or tool results. You can also see how much of your plan is left and when it resets.

<p>
  <img src="docs/images/context-breakdown.png" width="300" alt="Context breakdown popup for a reply: what fills the context, cache use and turn totals">
  <img src="docs/images/provider-quota.png" width="300" alt="Provider usage popup from a reply: the model, how much of the weekly quota is used and when it resets">
</p>

## Decide what needs your OK

Agents run commands without asking unless you say otherwise. Set rules for the ones you care about: allow a command, block it or make the bot ask first. Requests show up in the chat, the bell and on Home, where you approve or deny them.

The rules cover the shell of bots running on Claude Code. They do not cover Codex's own shell, and they are not a sandbox. [How BawtHub protects your computer and your keys](docs/SECURITY_DESIGN.md) says what bots can reach, how it works and what it doesn't protect.

## What stays on your computer, and what doesn't

[Privacy and outside services](docs/PRIVACY.md) lists the outside services we know of, what each one gets and how to turn it off. In short:

- Your chats, tasks and files are stored on your computer.
- An online model gets the messages, files and tool results it needs for a reply. For your first bot's first week, that includes this computer's specs, such as its processor and memory. A separate background model writes summaries and titles and cleans up what you say. Bots on a local model use a local one for that, unless you choose an online one yourself.
- Web searches go to a search service, and bots open web pages directly. Cloud voices and picture and video services get your text or images, if you add a key for them.
- BawtHub asks GitHub once a day whether there is a new version. You can turn that off in Settings > Updates.
- The installer offers a free HTTPS address, so other devices on your network can use the microphone. It comes from a BawtHub service that runs on Cloudflare, which puts your computer's home network address in public DNS and refreshes it every few minutes. Your chats don't go through it, and you can say no. [What it sees and keeps](docs/INSTALL.md#the-free-https-address).

## More

- [bawthub.com](https://bawthub.com): every feature, with screenshots
- [Installing, updating and removing](docs/INSTALL.md)
- [User guide](docs/USER_GUIDE.md)
- [Privacy and outside services](docs/PRIVACY.md)
- [How BawtHub protects your computer and your keys](docs/SECURITY_DESIGN.md)
- [Deployment guide](deploy/README.md)
- [YouTube](https://www.youtube.com/@bawthubbots)

BawtHub is free for noncommercial use under the [PolyForm Noncommercial 1.0.0](LICENSE) license. That includes the BawtHub avatar models in `frontend/starter-avatars/`.
