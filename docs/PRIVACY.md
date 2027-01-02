# Privacy and outside services

BawtHub runs on your own computer. This page lists what we know leaves it: who gets it, what they get, and how to turn it off. For what bots can reach on it, see [How BawtHub protects your computer and your keys](SECURITY_DESIGN.md).

## The short version

- **Chats, files and memories are saved on your computer.** Nobody at BawtHub can read them.
- **[Online AI models](#online-ai-models) get your messages,** plus the history, files and tool results they need.
- **A bot on a local model doesn't send its chats to an online one, unless you pick an online model for [background jobs](#background-jobs).** That model gets every bot's chats, and dictation before you press send.
- **[Web searches](#web-searches)** go to search engines.
- **The [free address](#the-free-https-address)** makes its name and your computer's local network address public. Chats don't pass through it.
- **We don't get reports of what you use or when BawtHub crashes, unless you send one.** A bot can write a [bug report](#bug-reports), and it's sent only when you press Send. We can also see [GitHub download counts](#telemetry-crash-reports-and-analytics) and, from installs using the free address, a check-in every five minutes.

Anything your computer or phone connects to also sees your internet address. That's true of every entry below, so it isn't repeated.

Where we don't know what a company does with the data, this page says so and links to its own policy.

**On this page:** [What BawtHub stores on your computer](#what-bawthub-stores-on-your-computer-by-default) · [On by default](#on-by-default) · [Only if you connect it or turn it on](#only-if-you-connect-it-or-turn-it-on) · [Services BawtHub runs](#services-bawthub-runs) · [Telemetry](#telemetry-crash-reports-and-analytics)

## What BawtHub stores on your computer by default

Stored here doesn't mean a copy never leaves. The rest of this page covers what does.

- Chats, tasks, projects, memories, uploaded files and settings. They are in a database and folders on the computer BawtHub runs on.
- Logs.
- Your passwords and API keys. A key is sent only to the service it belongs to.
- The sound of your voice, with the built-in voices and speech recognition. Both run on your computer, for calls and for dictating in the app. The exceptions are [cloud voices](#cloud-voices), [OpenAI Narrator](#call-narrators) and the [Android assistant button](#android-assistant-button). The words you said can still go to the [background model](#background-jobs) to be tidied up.
- What a local model reads and writes. [Background jobs](#background-jobs) and the bot's tools can still send some of it out.

## On by default

These happen without you connecting anything.

### Installing and updating

- **Who:** GitHub (Microsoft), which hosts BawtHub's releases, its source code and most of its images. Docker Hub (Docker), for the database and other base images. Sigstore, for the keys that check the release's signature. If your computer needs them: nodejs.org for the `bh` command, your Linux distribution for an SSH server, and on Windows, Microsoft, Canonical, Docker and NVIDIA.
- **What is sent:** requests for public files. No BawtHub account or ID.
- **When:** when you install, update or change settings. If Git is installed, each start also refreshes the copy of BawtHub's source code that bots can read.
- **What they can see:** which files were downloaded and when. Policies: [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), [Docker](https://www.docker.com/legal/docker-privacy-policy/).
- **Turn it off:** nothing is downloaded until you install or update. An [offline release bundle](INSTALL.md#offline-release-bundles) avoids most of it. There's no switch for the source code copy.

### Update check

- **Who:** GitHub (Microsoft).
- **What is sent:** a request for BawtHub's public list of releases, marked `BawtHub-update-check`. Not your version, and no ID.
- **When:** shortly after BawtHub starts, then once a day.
- **What they can see:** that BawtHub runs at your internet address. [GitHub's policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **Turn it off:** **Settings › Updates**, "Check for updates automatically". You then have to check for new versions yourself. `bh version` also asks GitHub, but only when you run it; add `--offline` to stop it.

### Speech and avatar models

- **Who:** Hugging Face, and Alpha Cephei for the small speech recognition model. With GPU voice, also NVIDIA.
- **What is sent:** requests for public model files. No audio and no text. Hugging Face's download tool adds the versions of the software it runs on.
- **When:** the first time each part starts. Some parts ask Hugging Face again later whether the files have changed.
- **What they can see:** which models you downloaded. [Hugging Face's policy](https://huggingface.co/privacy), [NVIDIA's policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). We don't know what Alpha Cephei logs, and didn't find a policy on [its site](https://alphacephei.com/).
- **Turn it off:** leave voice out when you install, and comment out `EMBED_IMAGE` in `tenant.env`. You lose voice, or the avatar's matching of movements to words.

### Voice samples

- **Who:** Hugging Face.
- **What is sent:** your browser, not the BawtHub computer, asks for the list of sample voices, and for each sample you play.
- **When:** you open the **Voices** page or add a voice, if a voice service that uses the samples is on.
- **What they can see:** which samples you played. [Hugging Face's policy](https://huggingface.co/privacy).
- **Turn it off:** there's no switch. Don't open those pages, or leave voice out.

### Emoji pictures for bots

- **Who:** jsDelivr, a public file host.
- **What is sent:** the code of the emoji you chose for a bot.
- **When:** once, when a bot with an emoji picture is created or changed, or BawtHub starts and the picture is missing. BawtHub then keeps its own copy.
- **What they can see:** which emoji was asked for. [jsDelivr's policy](https://www.jsdelivr.com/terms/privacy-policy-jsdelivr-net).
- **Turn it off:** there's no switch. Upload a picture for the bot instead.

### Web searches

- **Who:** without a search key, any of DuckDuckGo, Google, Yahoo, Yandex, Mojeek, Wikipedia and Grokipedia (xAI), in random order. Often YouTube (Google) too. A Codex bot can also use OpenAI's own search.
- **What is sent:** the search words, which a bot writes from what you asked. No name or account. The requests look like an ordinary browser's, not like BawtHub.
- **When:** a bot searches the web. By default it then opens the best results. Your background model gets the question and the text of those pages, and suggests more searches.
- **What they can see:** the search words. Policies: [DuckDuckGo](https://duckduckgo.com/privacy), [Google](https://policies.google.com/privacy), [Yahoo](https://legal.yahoo.com/us/en/yahoo/privacy/index.html), [Yandex](https://yandex.com/legal/confidential/), [Mojeek](https://www.mojeek.com/about/privacy/), [Wikipedia](https://foundation.wikimedia.org/wiki/Policy:Privacy_policy), [xAI](https://x.ai/legal/privacy-policy).
- **Turn it off:** for a chat bot, turn off **Web search** in **Edit bot**. That switch doesn't cover agent bots. For Claude Code bots, add `mcp__bawthub__web_search` to "Claude Code disabled SDK tools" in **Bots › Tuning**. Codex bots have no switch. Turning DuckDuckGo off in **Settings › Search** isn't enough: without another search service it's still used.

### Web pages bots open

- **Who:** any site a bot visits. For pages read without a browser, first Cloudflare, or Amazon if Cloudflare doesn't answer. When a bot uses Claude Code's own page reader, Anthropic is asked first whether the site is safe, and gets the site's name but not the full address.
- **What is sent:** an ordinary request for the page, plus anything the bot types into it. The request to Cloudflare or Amazon only asks for your own internet address, so a page can't trick BawtHub into opening something on your home network. It doesn't include the page's address.
- **When:** a bot reads or browses a page, or looks up a YouTube video.
- **What they can see:** what any website sees about a visitor. Policies: [Cloudflare](https://www.cloudflare.com/privacypolicy/), [Amazon](https://aws.amazon.com/privacy/).
- **Turn it off:** there's no single switch.
  - `AGENT_TOOLS=0` in `tenant.env` removes the built-in browser (Playwright) and one of the page readers (Crawl4AI). **Bots can still open web pages** with a simpler reader, `web_fetch`.
  - For a chat bot, turning off **Tools** in **Edit bot** stops that too, along with every other tool.
  - For Claude Code bots, add `mcp__bawthub__web_fetch` and `WebFetch` to "Claude Code disabled SDK tools" in **Bots › Tuning**. Codex bots have no switch. Either kind can still reach the internet from its own shell. A rule in **Ops › Approvals** can block shell commands, but [rules aren't a wall](USER_GUIDE.md#approvals).

### Pictures and Playground pages

- **Who:** any site named in a bot's reply, a task or a Playground page.
- **What is sent:** your browser loads the picture straight from that site. A Playground page is a small web page written by a bot. It can load files from other sites, and can send them anything that's in the page itself, including what you typed or ticked in it. What a page saves is kept in your BawtHub, separately for each page, until you delete that page forever. It can't read your BawtHub sign-in, your chats or another page's data.
- **When:** the picture comes into view, or you open the page.
- **What they can see:** the web address that was asked for, and your browser type. A web address can itself contain text.
- **Turn it off:** there's no switch.

### Android app

- **Who:** GitHub (Microsoft).
- **What is sent:** a request from your BawtHub computer for the app's public release list and file.
- **When:** you open **Settings › Phone app**, download or update the app, or use a passkey in it. Android can also trigger it when it checks that the app belongs to your address.
- **What they can see:** which files were asked for. [GitHub's policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **Turn it off:** `BAWTHUB_ANDROID_APP_URL=off` in `tenant.env`. You can't download the app from BawtHub then, or use passkeys in it.

### Desktop avatar app

Only if you install this separate app.

- **Who:** GitHub (Microsoft).
- **What is sent:** a request for the app's public update file.
- **When:** each time the app starts. It downloads an update only when you choose to.
- **What they can see:** that the app started at your internet address. [GitHub's policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **Turn it off:** "Check on launch" in the app's menu. You then have to check for updates yourself.

## Only if you connect it or turn it on

### Online AI models

- **Who:** the company whose model you connect: Anthropic (Claude), OpenAI (ChatGPT), xAI (Grok), Moonshot AI (Kimi), Z.ai or OpenRouter. OpenRouter passes your messages on to whichever company runs the model. A server you add yourself gets the same things.
- **What is sent:** your messages, the chat history, the bot's instructions and memories, files and pictures you attach, and the results of its tools, which can include files from your computer. Also your key or sign-in. On a new install, the first bot also gets your computer's system, processor, memory, free disk space and graphics card for a week, so it can suggest a local model that fits.
- **When:** every reply. At night, a chat bot on an API key also sends the day's chat and its memories to its own model, to update what it remembers and to dream.
- **What they can see and keep:** all of it. How long they keep it, and whether they train on it, depends on the company and your plan there. Policies: [Anthropic](https://www.anthropic.com/legal/privacy), [OpenAI](https://openai.com/policies/privacy-policy/), [xAI](https://x.ai/legal/privacy-policy), [Kimi](https://www.kimi.com/user/agreement/userPrivacy), [Moonshot AI](https://platform.moonshot.ai/docs/agreement/userprivacy), [Z.ai](https://docs.z.ai/legal-agreement/privacy-policy), [OpenRouter](https://openrouter.ai/privacy).
- **Turn it off:** use a local model, or disconnect the account in **Settings › Models**. For the nightly part, turn off **Memory** and **Dreams** in **Edit bot**.

While an account is connected, BawtHub also:

- renews Claude and ChatGPT sign-ins in the background, even when you aren't chatting;
- asks the company how much of your plan or balance is left, after replies and when you open the page that shows it;
- fetches OpenRouter's public price list for most online models, even if you don't use OpenRouter. No key or personal data goes with it, and there's no switch.

### Background jobs

- **Who:** whichever model does your background jobs. If you haven't chosen one, BawtHub picks it: from your bots' connections first, then from any other API key you've connected. It never picks a Claude or ChatGPT subscription.
- **Whose chats it gets:**
  - **If BawtHub picked the model,** a bot on a local model uses a local one for these jobs instead. A bot tagged private uses only the company that already gets its chats, or a local model. The backup model isn't used for either. If no allowed model works, the job is skipped and the health list says why.
  - **If you picked the model yourself,** it gets the chats of every bot, including local and private ones. So does a model you pick for a single job.
  - **If you set a bot to use its own model,** that model does the bot's summaries, titles, speech cleanup, lookups, web searches and profile summary, whatever you picked above. The shared model and its backup don't get them. Choose "This bot's own model" under **Background jobs**, next to the bot's model in **Bots**.
    - If its model can't do these jobs, they're skipped. A model used through a subscription sign-in can't.
    - Pictures you send the bot from then on get no captions.
    - Two things can still reach another model. When a different bot looks up past chats, the model doing that bot's jobs reads what it finds, which can include this bot's chats. Guidance suggestions, if you set them up, always use the shared model.
- **What they can see and keep:** the same as for [online AI models](#online-ai-models).
- **Turn it all off:** this takes three places.
  1. In **Ops › System jobs**, under **Job Models**, set the default job model to a local one, and check that the other jobs there and the backup don't name an online one. Leaving the default empty doesn't turn it off. That page also says whether you or BawtHub picked the current one. After an update from an older version it counts as BawtHub's pick until you pick a model again.
  2. In **Bots › Tuning**, make sure "Speech cleanup model" is empty or names a local model, or turn off "Clean up speech before sending". That model isn't listed under Job Models.
  3. In **Bots**, check that no bot with an online model has **Background jobs** set to its own model. The shared model is the default.

  With only local models and subscriptions connected, nothing goes out this way.

A private chat isn't saved, so it isn't summarized, named or looked up later, but what you say in one is still tidied up.

| Job | What is sent | When |
| --- | --- | --- |
| Chat summaries | The older part of a chat | Through the day, and when a chat gets long |
| Chat titles | The first message of a chat | When you start one |
| Speech cleanup | What you said, the last two messages of the chat, and a word list: your bots' names, your models' names and any words you added. **When you dictate, this goes before you press send**, even if you then delete it | Each time you speak. On unless you turn off "Clean up speech before sending" in **Bots › Tuning** |
| Looking up past chats | The question, with matching parts of past messages and tasks. If the bot asks for them, also task reviews and the commands it ran | A bot looks something up from the past |
| Web search | The question, and text from the pages found | A bot searches the web |
| Picture captions | A small copy of each picture you upload, except to a bot tagged private or one that uses its own model for these jobs | After you upload it |
| Writing help | The text you're working on: a bot's instructions, a picture idea, or a task with its pictures | You press the button for it |
| Profile summary | What's saved in that profile | You choose **Rebuild profile** |
| Guidance suggestions | Your own messages to a bot | Only if you set it up. Leaves out bots tagged private |

### Call narrators

A narrator tells you the short version of a bot's reply on a call. Both are off until you pick one, for a call or in **Edit bot**.

- **Narrator:**
  - **Who:** the company behind the Narrator model. If you haven't chosen one, that is Claude Haiku, on an API key you connected that offers it, such as Anthropic's. For a private bot or one on a local model, BawtHub never picks an online one itself. A model you choose for every bot also gets the calls of bots on local models, but not of private ones.
  - **What is sent:** the recent chat, what you say on the call, what the bot writes, and the steps it takes. To open what you ask to see, also the names of pages and items it could mean. Not your microphone audio.
- **OpenAI Narrator:**
  - **Who:** OpenAI, with your API key.
  - **What is sent:** your microphone audio, the bot's instructions, recent chat and what the bot writes.
- **When:** during a call with that narrator on.
- **What they can see and keep:** the same as for [online AI models](#online-ai-models).
- **Turn it off:** set **Who speaks** to the bot's own voice in the call settings, or **Live calls** to **Read the full reply** in **Edit bot**. If the app says a change on a call is for this call only, narration comes back on the next call until you change **Live calls**. Or give Narrator a local model.

### Cloud voices

- **Who:** OpenAI, xAI or Microsoft Azure, if you add a key and choose one of their voices.
- **What is sent:** the text to be spoken. OpenAI Narrator gets more: see [call narrators](#call-narrators).
- **When:** a reply is spoken, or during the call. xAI is also asked now and then whether it's available.
- **What they can see and keep:** the text and audio. Policies: [OpenAI](https://openai.com/policies/privacy-policy/), [xAI](https://x.ai/legal/privacy-policy), [Microsoft](https://privacy.microsoft.com/en-us/privacystatement).
- **Turn it off:** choose a built-in voice, or remove the key.

**Copying a voice** with the built-in voices needs a free Hugging Face token. Hugging Face gets the token. Your recordings stay on your computer.

### Pictures and video

- **Who:** xAI or OpenAI.
- **What is sent:** the description, and the picture if you're changing one.
- **When:** a bot makes a picture or video.
- **What they can see and keep:** both. Policies: [xAI](https://x.ai/legal/privacy-policy), [OpenAI](https://openai.com/policies/privacy-policy/).
- **Turn it off:** remove the key, or the tool from the bot.

### Search accounts

- **Who:** Tavily, Brave, Reddit or X.
- **What is sent:** the search words and your key.
- **When:** a bot searches.
- **What they can see and keep:** the searches, tied to your account. Policies: [Tavily](https://tavily.com/privacy), [Brave](https://api-dashboard.search.brave.com/documentation/resources/privacy-notice), [Reddit](https://www.reddit.com/policies/privacy-policy), [X](https://x.com/en/privacy).
- **Turn it off:** **Settings › Search** or **Settings › Integrations**.

### Notifications

- **Who:** the company behind your browser or phone: Google (Chrome and the Android app), Apple (Safari and the iPhone app), Mozilla (Firefox) or Microsoft (Edge).
- **What is sent:** the title and text of the notification, and a link to open.
- **When:** a bot notifies or calls you, once you've turned notifications on for that device.
- **What they can see:** in browsers and the Android app, the text is encrypted, so the company sees only which device it's for, when, and its size. **In the iPhone app, Apple can read the title and text.** Policies: [Google](https://policies.google.com/privacy), [Apple](https://www.apple.com/legal/privacy/), [Mozilla](https://www.mozilla.org/en-US/privacy/firefox/), [Microsoft](https://privacy.microsoft.com/en-us/privacystatement).
- **Turn it off:** turn notifications off on that device. BawtHub can then only show them while it's open.

### Android assistant button

- **Who:** your phone's speech service. BawtHub picks Google's if it's on the phone, and otherwise the one your phone is set to use.
- **What is sent:** the button asks that service to recognize **your voice** online, so it may receive the audio. We don't know what it keeps. [Google's policy](https://policies.google.com/privacy).
- **When:** you make BawtHub your phone's assistant app and press the assistant button.
- **Turn it off:** choose another assistant app in Android's settings. Dictating and calling inside the BawtHub app don't use it. For where those go, see [cloud voices](#cloud-voices) for calls and [background jobs](#background-jobs) for the text of what you dictate.

### Version check for the agent tools

- **Who:** PyPI (Python Software Foundation) and GitHub.
- **What is sent:** requests for the public pages of three packages that Claude Code and Codex bots use.
- **When:** once a day, if you turn on Harness Version Check in **Ops › System jobs**. It's off by default.
- **What they can see:** which pages were asked for. Policies: [PyPI](https://policies.python.org/pypi.org/Privacy-Notice/), [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **Turn it off:** turn it off again there. An update from an older version turns it off too, unless a bot was set to get its task.

### Topic reports

- **Who:** the news sites the report uses, such as the BBC, NPR, NASA, The Verge or ESPN, and a [web search](#web-searches) for topics you type.
- **What is sent:** a request for each site's public feed, marked as BawtHub, and for some of the stories.
- **When:** the report runs. There are none until you add one.
- **What they can see:** which feeds and stories were asked for. Each site has its own policy.
- **Turn it off:** delete the report.

### Accounts and services you connect

Each one gets what bots do with it, and your key or sign-in for it. None is connected until you do it, and disconnecting it stops it.

| Service | What it gets |
| --- | --- |
| Gmail, YouTube, Google Keep | What bots read, write, send or upload there. [Google's policy](https://policies.google.com/privacy) |
| Your own mail server | Mail bots read and send |
| The company that hosts your calendar, such as Google or Microsoft | A request for the calendar, through its private link, each time a bot looks. BawtHub doesn't keep a copy of the calendar, but events a bot reads go to [its model](#online-ai-models) and can appear in your chats |
| GitHub | The repositories, tasks and changes bots work with. [GitHub's policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) |
| Sign in with Google or another provider | That you signed in to BawtHub, and when |
| MCP servers | Whatever a bot sends the tool. BawtHub also asks each one, about every 30 minutes, whether it's another BawtHub |
| Another BawtHub you connect | Messages between the bots, and your install's ID and name. It's contacted about twice a minute |
| Skill sources you add | A request for the files |
| Ollama's library and Hugging Face, once you connect Ollama | What you type in the model search under **Add model**, which goes to both, and the model you download. [Ollama's policy](https://ollama.com/privacy), [Hugging Face's policy](https://huggingface.co/privacy) |
| S3 storage | Your uploaded files, if you choose it instead of your own disk |
| Home Assistant, Nextcloud, Sonarr, Radarr, SABnzbd, host access, monitors | What you point them at. Usually your own devices |
| Tailscale | A separate app. See [Tailscale's policy](https://tailscale.com/privacy-policy) |

## Services BawtHub runs

There are three: the free HTTPS address, bug reports and the website.

### The free HTTPS address

BawtHub runs on your computer. The free address, such as `https://hub.bawthub.net`, is an exception: it needs a service that BawtHub runs on Cloudflare, at `names.bawthub.net`.

**Your chats, files and calls don't go through it.** Your devices connect straight to your computer.

- **Who:** BawtHub, on Cloudflare. Let's Encrypt issues the certificate.
- **What is sent:** the name, this computer's address on your network (such as `192.168.1.20`), and a code made from this computer's ID.
- **When:** during the install, then every 5 minutes while the address is on, to keep it pointing at the right place. That also tells us the install is active.
- **What we keep:** the name, the network address, your country, when it was made and last seen, and scrambled forms of your internet address and the computer's code. The scrambled internet address can be worked back to the real one.
- **What anyone can look up:** the name and your computer's network address, in public DNS. That address only works inside your network. The name also stays in public certificate records for good.
- **What the others see:** Cloudflare sees the same as we do and may keep its own records. Let's Encrypt sees the name and your internet address. While a certificate is made, public DNS services run by Cloudflare, Google, Alibaba or Tencent may be asked about the name. Policies: [Cloudflare](https://www.cloudflare.com/privacypolicy/), [Let's Encrypt](https://letsencrypt.org/privacy/).
- **On by default?** No. The installer asks, and sends nothing to this service until you accept a name. If it can't ask, it leaves the address off unless you passed `--managed-https` or `--name`.
- **Turn it off:** answer `n`, or install with `--no-managed-https`. Without an `https://` address, other devices can open BawtHub in a browser but can't use the microphone, passkeys or notifications, and the Android app won't connect.

Turning it off later, or uninstalling and keeping your data, stops the check-ins, takes the name and your network address out of public DNS, and deletes the network address from the service. The service keeps the name for you. After a full erase it still keeps the name and the scrambled codes, so only the same computer can take the name again. [The free HTTPS address](INSTALL.md#the-free-https-address) has the full list of what's kept and how to stop.

If you use your own domain instead, BawtHub's service isn't involved. Let's Encrypt and your DNS provider are.

### Bug reports

When something in BawtHub goes wrong, a bot can offer to write a report for the people who make it. You see the whole report first and can change it. **Nothing is sent until you press Send.**

- **Who:** BawtHub, on Cloudflare, at `reports.bawthub.com`.
- **What is sent:** what you asked for, what happened, what should have happened, an error message if there is one, your BawtHub version, the kind of computer and how BawtHub was installed. A random key made only for bug reports goes with it, so we can tell which reports came from the same install. The popup shows all of it, exactly as it's sent.
- **What is taken out first:** BawtHub looks for passwords, keys, addresses and names and removes them. It can miss some, so read the report before you send it.
- **When:** when you press Send. After that, BawtHub asks the service once a day whether the bug is fixed, until it is fixed or closed.
- **What we keep:** the service keeps the text until we collect it, or for 30 days at most. It keeps scrambled forms of the key and your internet address to limit and block spam: the address for 30 days and the key for a year. If we block a sender, it keeps both until we unblock them. We keep the collected report, with the scrambled key, for a year, or for 30 days if it's junk.
- **Who reads it:** we do. An AI model from an outside company may also read it, to group repeats and spot junk.
- **What the others see:** Cloudflare sees the report and your internet address, and may keep its own records ([policy](https://www.cloudflare.com/privacypolicy/)).
- **On by default?** Bots can offer to write one. Nothing is sent without you.
- **Turn it off:** press **Don't send**.

### The bawthub.com website

This is separate from the app, and only matters if you visit it.

- **Who:** Cloudflare, which hosts the site and counts visits with its own script. The skills page also loads scripts from jsDelivr and the list of skills from GitHub.
- **What is sent:** what any website sees about a visitor, such as your internet address, your browser and the page you opened.
- **When:** when you open a page.
- **Turn it off:** a content blocker can stop the visit counter.
- **Policies:** [Cloudflare](https://www.cloudflare.com/privacypolicy/), [jsDelivr](https://www.jsdelivr.com/terms/privacy-policy-jsdelivr-net), [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Telemetry, crash reports and analytics

**BawtHub doesn't send us reports about which features you use or when the app crashes, unless you press Send on a [bug report](#bug-reports).** We can also see GitHub download counts, and check-ins every five minutes from installs using [the free address](#the-free-https-address), which show that an install is active. There's no advertising. We checked the source code of BawtHub, its phone apps and its desktop app.

Some of the software inside BawtHub has its own reporting:

| Software | Its reporting |
| --- | --- |
| Claude Code (Anthropic) | Usage and error reports are turned off |
| Codex (OpenAI) | Usage reports and feedback are turned off |
| Traefik, used for `https://` | Its version check and usage reports are turned off |
| Prisma, used to update the database | Its usage report is turned off |
| Better Auth, used for sign-in | Turned off |
| vLLM, one way to run local models | Its usage report is turned off |
| Hugging Face's download tool | **Not turned off.** It sends software versions with its downloads |
| The built-in browser, the Crawl4AI page reader and Android's web view | **We don't know.** We haven't checked what they send by themselves |

`LLM_BAWT_HARNESS_TELEMETRY=1` turns the Claude Code and Codex reports back on. Nothing sets it for you.

Turned off means the software's own setting for it is off. We haven't recorded all of BawtHub's network traffic to look for anything else.

## Found something missing?

Please [open an issue](https://github.com/bawthub/bawthub/issues). A connection that isn't on this page is a mistake we want to fix.
