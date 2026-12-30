# User guide

How to get around BawtHub once it's running. To install, update or remove it, see [Installing, updating and removing](INSTALL.md).

## Finding your way around

The menu has these sections. Open the arrow beside a section to see its pages.

| Section | What it's for |
| --- | --- |
| **Home** | Shortcuts to the pages you use most |
| **Chat** | Talk to your bots, by text or voice, and look back through past conversations |
| **Tasks** | Work you've given your bots: what's queued, in progress or waiting for you |
| **Repos** | Your code, and the changes your bots made to it |
| **Studio** | Make images and videos, and find the ones you made |
| **Bots** | Create bots and change their model, instructions, tags, skills and memory |
| **Ops** | Approvals, schedules, account limits and the health of your install |
| **Settings** | Your account, models, connections, voices, look and updates |

You can rearrange the menu and the Home page in **Settings › Navigation**.

To jump to any page, conversation, project or message, press **Ctrl+K** (**⌘K** on a Mac) or use the search button at the top.

## Chat

Pick a bot, type and press **Enter**. **Shift+Enter** starts a new line.

- **Photos and files:** use the attach button beside the message box.
- **Commands:** type `/` to see what's available.
- **Everything else:** the **Menu** button by the message box holds the model picker, voice, scheduled messages, the bot's color and **Edit bot**.

**While a bot is working** you can keep typing. Your message reaches it partway through, so you can correct its course. To hold a message until the bot finishes, or to stop it and take over, right-click **Send** (long-press on a phone) and choose **Send after this turn** or **Interrupt now**. Some bots can't take a message mid-reply; theirs waits its turn.

**Conversations:** open the conversations list to go back to an earlier one or start another. A private conversation isn't saved to your history and is gone when you leave it.

**Tool cards** show each thing a bot did, such as reading a file or running a command. Open one for the details.

## Voice

- **Dictate:** press the microphone in the message box and talk. Your words appear as text you can edit before sending.
- **Call:** press **Start voice call** to have a spoken conversation. **Mute** and **End call** are in the call controls.
- **Read replies aloud:** turn on spoken replies in the chat **Menu**.

Choose a bot's voice in **Edit bot**, and listen to the choices in **Settings › Voices**.

**If the microphone doesn't work:** browsers only allow it on an `https://` address or on `localhost`. Open BawtHub at its `https://` address, and check that your browser has permission to use the microphone. If voice was left out when you installed, turn it on with the installer's [Change settings](INSTALL.md#update-change-settings-or-remove).

## Models and bots

**Add a model** in **Settings › Models › Add model**. Connect a subscription, an API key or a local model server there first if you haven't already.

**Add a bot** in **Bots › New Bot**. Give it a name, say what it should do and choose its model. **Write the prompt for me** turns your description into a full prompt, and **Undo** brings your words back. Everything else is already set and waits under **Advanced**, where **Runs as** decides what kind of bot it is:

- **Chat** bots talk, and can use the tools you allow.
- **Claude Code** and **Codex** bots are agents. They can also work with files, run commands and take on tasks.

To change a bot later, open it in **Bots**, or choose **Edit bot** from the chat menu. You can give it a fallback model to use when its main one isn't available.

## Tasks

Ask a bot in chat to take something on, or add it yourself with **New task** in **Tasks › Projects & Tasks**. Say what you want, choose **Who works on it** and select **Create and start**. The bot starts right away if it's free, or after its current task. A task with no bot waits in **Queued**.

**Tasks › Board** shows everything by status. Two are worth watching:

- **Review:** the bot needs you to look at something or decide.
- **Blocked:** the bot can't go on. The card says why.

Use a project to group related tasks. Its **Context Prompt** tells bots what they should know before working on any of them.

## Repos

1. Select **Add repository** in **Repos**.
2. Choose **Clone from URL** and paste the address, or **Browse folders** to pick one that's already there.
3. Ask an agent bot to work on it.
4. Look over the changes in **Repos › Changes**.
5. Select the files you want and choose **Commit selected**. You see the request first, then pick the bot that makes the commit.

**For a private GitHub repository**, connect GitHub first in **Settings › Integrations**, under **Code hosting**. If it asks for a token, create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens) for just the repositories you want, with **Contents** set to **Read**, or **Read and write** if bots should push. Don't put a token in the repository address.

## Approvals

Bots run most actions without asking. On a new install they stop and ask before riskier commands such as deleting folders, using `sudo`, force-pushing to a main branch, dropping database tables or running a script straight from the internet.

Requests wait in **Ops › Approvals**. Change what needs your OK under **Rules** there: each rule allows an action, blocks it or asks you first.

Rules are a safety net, not a wall. Agent bots can also reach the computer BawtHub runs on unless you [turned that off](INSTALL.md#what-bots-can-reach), so only give them work you'd trust them with.

## Schedules

**Ops › Schedules › New schedule** sends a bot a message later, once or on repeat. For a one-off reminder you can also use **Schedule** in the chat menu.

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

**Muted until** and **Weekly maintenance** stop bots being woken during planned work. A failure still shows in the bell.

## Connections

- **Other tools:** add an MCP server in **Settings › MCP servers**, then choose which bots can use it.
- **Search and GitHub accounts:** **Settings › Integrations**.
- **Other computers:** **Settings › Host access** lets bots work on another computer over SSH.

## On your phone

Open BawtHub's `https://` address in your phone's browser while you're on the same network. For Android there's also an app: **Settings › Phone app**, then **Download for Android**.

### Away from home

BawtHub's address only opens on your home network. To use it anywhere, put your phone and the BawtHub computer on a private network with [Tailscale](https://tailscale.com/download), a separate app that's free for personal use. You keep the same address, sign-in, chats and calls.

Use a personal Tailscale network that only you belong to. By default, other people on a shared Tailscale network can reach this computer too. Reaching it doesn't sign them in to BawtHub, but they can open its sign-in page.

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
2. Turn off Wi-Fi to test it, then open your usual BawtHub address or the BawtHub app.

**Good to know**

- The computer has to be on, awake and online, and Tailscale has to be on at both ends. On a Mac, stay signed in too.
- If it works at home but stops working away, your router may have given the computer a new number. Repeat steps 2 to 5. To prevent it, reserve the computer's address in your router's settings.
- Tailscale asks you to sign in on the computer again after 180 days, and away access stops until you do. If you'd rather it didn't, open the computer's menu in **Machines** and choose **Disable key expiry**. This is optional.
- Don't open or forward a port for BawtHub on your router. That puts its sign-in page on the public internet, and this doesn't need it.

## From a terminal

The installer adds a `bh` command:

```bash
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

Set your own for opening pages in **Settings › Navigation › Shortcuts**.

## If something isn't working

- **A bot doesn't answer:** check in **Settings › Models** that its provider is still connected, and in **Ops › Limits** that you haven't reached a limit.
- **Something looks down:** **Ops › Services** shows what's running.
- **You're behind on updates:** **Settings › Updates** shows the version you have and how to get the next one.
