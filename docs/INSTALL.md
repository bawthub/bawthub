# Installing, updating and removing BawtHub

The [README](../README.md) has the one-line install. This page covers everything else.

## Requirements in detail

- **macOS (Intel or Apple Silicon):** [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/). On Apple Silicon the native arm64 images are used; don't force `linux/amd64`.
- **Linux (amd64 or arm64):** [Docker Engine](https://docs.docker.com/engine/install/) with the [Compose v2 plugin](https://docs.docker.com/compose/install/linux/), usable by your user, plus `curl` and Python 3.9 or newer (`python3 --version`; no packages needed).
- **Windows 10 (2004 or newer) or 11, 64-bit (Intel/AMD):** nothing to install first. The install line lists what it will set up, asks once, and asks Windows for administrator permission once. BawtHub is installed inside WSL (its own `BawtHub` Linux system, `~/bawthub` there), and you open it from Windows at `http://localhost:3000` or from other devices at this PC's address.

Run `docker info` and `docker compose version` to check Docker. Give Docker at least 4 GB of memory for chat and voice; below that, voice replies start off, and below 2 GB the installer stops. If your bots will build and run apps, give it 10 GB. The images take about 12 GB for chat and bots, or about 31 GB with voice replies and agent tools. The installer needs at least 15 GB free where Docker keeps images and 5 GB on the install disk. No GPU, Node or PostgreSQL is needed on the host.

## What the install line does

1. Downloads `install.sh` (or `install.ps1`) from the latest GitHub release.
2. Downloads the rest of that same release: the source snapshot, image pins, checksums and `release.sigstore.json`.
3. Checks with [cosign](https://github.com/sigstore/cosign) that every file was signed by this repository's release workflow on `main`. If anything doesn't match, it stops before changing anything.
4. Runs the verified installer, which unpacks BawtHub into `~/bawthub`, pulls each image from GHCR by the digest the signed release pins, starts it and prints the address.
5. Offers a free HTTPS name for your install, such as `https://hub.bawthub.net`, so phones and computers on your network can use the microphone and passkeys. It says what that shares, asks first and lets you pick the name; you can change it later in **Settings > Updates**, under **Address**. The name comes from a BawtHub service that runs on Cloudflare, and it makes this computer's network address public; your chats don't go through it. An install that can't ask, because there's no terminal or `BAWTHUB_NONINTERACTIVE=1` is set, doesn't set it up unless you pass `--managed-https` or `--name`. See [The free HTTPS address](#the-free-https-address). On a Mac this asks for your password once, to forward port 443. If the name can't be set up, the install still finishes without it.
6. Adds the `bh` command, for example `bh status`, `bh logs` and `bh update`.
7. Opens BawtHub in your browser. On a computer without a desktop, or an install that can't ask, it only prints the address.

Everything BawtHub contacts outside your own hardware, and how to turn it off, is on [Privacy and outside services](PRIVACY.md).

On Windows, `install.ps1` first prints what it will do on this PC (only steps not already done) and asks once, then:

- turns on WSL 2 if needed (if Windows needs a restart for that, the install carries on by itself after you sign in);
- adds a Linux system named `BawtHub` (Ubuntu 24.04, checked against Ubuntu's published checksums), separate from any Linux you already have;
- installs Docker Engine in it, and the NVIDIA Container Toolkit when the PC has an NVIDIA card (no Docker Desktop: it only runs while someone is signed in);
- keeps WSL from sleeping when idle and turns on mirrored networking, so other devices can reach BawtHub;
- adds a timer inside the `BawtHub` Linux system that checks every 10 minutes and, when Linux holds more than 2 GB of file cache, gives it back to Windows;
- adds a startup task, `BawtHub (<your user>)`, that starts it when you sign in to Windows, with your usual permissions, and brings it back within about a minute if it stops ([or keeps it running with nobody signed in](#keep-it-running-when-nobody-is-signed-in-windows)), and a firewall rule that opens ports 80, 443, 3000 and 8443 on private (home or work) networks, not public ones;
- then runs the steps above inside that Linux system, in the administrator window. When that window closes, the window you started from shows the address and the setup link, and your browser opens;
- adds a `bh` command to your Windows PATH that runs `bh` inside that Linux system, so `bh status`, `bh chat` and `bh update` work from PowerShell or Command Prompt, including the window you installed from.

To stop BawtHub, run `bh stop`; it stays stopped until `bh start`. `wsl --shutdown` alone doesn't last, because the startup task starts it again. To keep its Linux system off too, disable that task in Task Scheduler and then run `wsl --shutdown`.

Running the install line again on a PC that already has BawtHub shows its address and lets you open it, update or repair it, change settings or uninstall it. If phones and other computers can't reach BawtHub, check that Windows doesn't treat your home network as public: **Settings > Network & internet > Wi-Fi** (or **Ethernet**) **>** your network **> Private network**. Unattended: ``& ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes``. That doesn't set up [the free HTTPS address](#the-free-https-address); it prints the command that adds it later.

**Before erasing the Windows Linux system**, save your backups and recovery files separately outside it. Erasing deletes the default backup folder and local keys.

#### Keep it running when nobody is signed in (Windows)

A new install asks which you want. By default BawtHub starts when you sign in and stops when you sign out. For a PC that works as a server, it can run from boot with nobody signed in. Windows then gives it **administrator rights**. Any program you run on this PC could then get administrator rights through BawtHub's Linux system, even with computer access off, and Windows doesn't ask you first. So could bots you let use the computer.

Updates never change your choice. Installs from before there was a choice run with nobody signed in; an update tells you so. To switch, run one of these in PowerShell; Windows asks for permission once, and BawtHub updates and restarts:

```powershell
# Start when I sign in, with my usual permissions
& ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes -SignInOnly
# Keep running with nobody signed in, with administrator rights
& ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes -AlwaysRunning
```

To remove it on Windows, run `bh uninstall` in PowerShell or Command Prompt. It removes BawtHub's containers and keeps your data and settings, then asks whether to remove the startup task and firewall rule (default yes). It also asks whether to erase the `BawtHub` Linux system, which deletes all BawtHub data on the PC; it only does that if you type `ERASE`. Erasing also takes out the rest of what the install added: the WSL settings it put in `.wslconfig` (settings you had before are kept; for an install made before this version, which didn't record what it added, it asks first), the `bh` command and its PATH entry, its folder in `%LOCALAPPDATA%\BawtHub`, and the BawtHub Avatar app if you installed it. It also gives back the free HTTPS name; if the name service can't be reached, it stops before erasing anything so you can try again later. WSL itself stays, since other Linux systems may use it. If `bh` is missing, run `powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\BawtHub\bin\install.ps1" -Uninstall` in PowerShell instead.

To install a specific release instead of the latest, use its tag in the address, for example `https://github.com/bawthub/bawthub/releases/download/vX.Y.Z/install.sh`.

## Install options

Pass options after `bash -s --`. In a terminal, a first install still asks what your options leave open; set `BAWTHUB_NONINTERACTIVE=1` on the `bash` command to take the defaults. For example, chat and bots only on a fresh install:

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | bash -s -- install --core-only
```

Add optional parts later with **Change settings**. To install into another folder, set `BAWTHUB_DIR` (use the same value on later runs):

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | BAWTHUB_DIR="$HOME/bawthub-second" bash -s -- install --core-only \
  --tenant-name bawthub-second --port 13000 --service-port 18642 --mcp-port 18001 --preview-port 13101
```

`--preview-port` is the first of two coding-preview ports. If a port is busy, the installer names the flag to change. See every option with `bash ~/bawthub/deploy/install.sh --help`.

Other useful options:

| Option | What it does |
| --- | --- |
| `--no-managed-https` | Skip [the free HTTPS address](#the-free-https-address) and the BawtHub service behind it |
| `--name hub` | Ask for a particular free name, here `hub.bawthub.net` |
| `--host-access off` | Don't let bots reach this computer (see below) |
| `--gpu on` or `--gpu off` | Use the Moshi voice on an NVIDIA GPU, or don't. A first install offers it when your GPU can run it |
| `--cli-only` | Install only the `bh` command, for a BawtHub on another computer |

### What bots can reach

**BawtHub is built for bots that can use your computer,** so they can work on your projects, look after the machine and run BawtHub itself. That's how we use it every day, and how we'd rather you ran it. It's a personal tool, not built for a company environment that holds proprietary data. A new install starts with this off, so you decide first. [On or off?](SECURITY_DESIGN.md#on-or-off) lists what each choice gives you and what it risks.

**An admin turns it on in BawtHub.** The installer only prepares a login for the bots. BawtHub asks when a bot first needs it, and you can change your answer any time in **Settings > Computer access**. With it on, bots can run commands and use Docker as your user, so they can change anything you can. [Approval rules](USER_GUIDE.md#approvals) make them ask before riskier commands, but a bot tricked by a web page or a repo could still get at your saved API keys and logins. **On Windows, it also gives them full administrator rights on the PC, without Windows asking you, if BawtHub [runs with nobody signed in](#keep-it-running-when-nobody-is-signed-in-windows).** Installs from before that choice do. Installs from before this choice existed have it on; the installer says so when it finishes, and BawtHub asks once whether to keep it.

**While it's off, bots work in a space of their own.** There they can make files, run commands, install packages and use the internet. This space is new: it first shipped in v0.1.232 and hasn't had months of daily use, so some things may not work there. They can't reach your computer, your router, other devices at home or your saved logins from it. One exception: for up to a minute after your internet provider changes your home's public address, they could reach what your router already opens to the internet. If your home has more than one public address, list the others as `BAWT_WORKSPACE_REFUSED` in `~/bawthub/deploy/tenant.env`. We've tested it on Linux, Windows 11 and a Mac with Apple Silicon, but [not on every system](SECURITY_DESIGN.md#what-isnt-protected).

**To leave the login out entirely,** add `--host-access off` when you install, or remove it later:

```bash
bash ~/bawthub/deploy/install.sh configure --host-access off
```

That removes the login only. Turn **Settings > Computer access** off too: while it's on, bots can still reach your home network without the login. [How BawtHub protects your computer and your keys](SECURITY_DESIGN.md) covers the design and its limits.

With computer access on, a bot can still show you a live preview of BawtHub even without that login. The preview has its own limited access to the database, without passwords or sign-in data.

## The free HTTPS address

BawtHub runs on your computer. The free address, such as `https://hub.bawthub.net`, is an exception: it needs a service that BawtHub runs on Cloudflare, at `names.bawthub.net`. The installer tells you this before it contacts the service.

**Your chats, files and calls don't go through it.** Your devices connect straight to your computer, and the certificate's private key never leaves it.

| | |
| --- | --- |
| What the service sees | The name, this computer's address on your network (such as `192.168.1.20`), your internet address, and a code made from this computer's ID (a hash, never the ID itself). BawtHub checks in every 5 minutes while the address is on. |
| What it keeps | The name and any earlier names, the network address, your country, when the name was made and last seen, a hash of that code, the codes used to prove the name for its certificate, and a hash of your internet address with the times names were requested from it. That last hash can be worked back to the address. There is no set date for deleting any of this. |
| What anyone can look up | The name and this computer's network address, in public DNS. That address only works inside your network. The name also stays in public certificate records for good, even after you stop using it. |
| Who else is involved | Cloudflare runs the network and the DNS, so it sees the same things and may keep its own records. Your computer gets its certificate from Let's Encrypt, which sees the name and your internet address. |

BawtHub has request logs turned off for this service.

**To say no,** answer `n` when the installer asks, or install with `--no-managed-https`. An install that can't ask leaves the address off unless you passed `--managed-https` or `--name`. Without the address, phones and other computers can still open BawtHub at its `http://` address, but browsers there won't allow the microphone, passkeys or notifications, and the Android app won't connect. You can use your own domain instead: run `bash ~/bawthub/deploy/install.sh`, then **Change settings**.

**To stop using it,** run `bash ~/bawthub/deploy/install.sh configure --https-domain off`. The check-ins stop, the name and network address come out of public DNS, and the service deletes the network address. The same happens if you uninstall and keep your data. The service keeps the rest of the list above, so the name stays yours: `configure --managed-https`, or running Install again, brings the same one back. If the service can't be reached, the installer says so and tells you how to try again. If the service fills up, a name that has been off for four months can lose its place. Installing again on the same computer with that name asks for it back.

A full erase also takes the name out of public DNS. If the service can't be reached, the installer stops and asks; if you erase anyway, the name and this computer's network address may stay there. The service still keeps the name, when it was made and removed, the hash of this computer's code and the hash of your internet address. That way no other computer can take the name, and you can have it back: install BawtHub on the same computer again and type the same name. The computer is recognized by an ID its system keeps, so reinstalling Windows, macOS or Linux itself usually ends that. If the service didn't save a matching computer ID, it can't recognize your old name.

## Set up your first bot

1. Open the setup link the installer printed. Lost it? Run the install line again on the computer BawtHub is on and choose **Finish setup**, or run `bh open`. If you open the address yourself (normally `http://localhost:3000`), enter the one-time setup code shown there. Treat both like a password.
2. Create your administrator account.
3. Connect a provider: sign in with a subscription or enter an API key.
4. Choose your bots. **Choose presets** asks what you'll use BawtHub for and suggests a team. **Create a custom bot** makes one: pick its model, then name it.
5. Go through the last steps and select **Finish setup**.
6. Open **Chat**, pick your bot and send a short message. A reply means it's working.

The [user guide](USER_GUIDE.md) covers what to do next.

Keep the install on the local machine or a trusted network; don't expose its ports to the internet. On a plain `http://` LAN address, sign in with your password; passkeys need HTTPS or `localhost`. See [Access and sign-in](../deploy/README.md#access-and-sign-in) before changing the address or adding a reverse proxy.

## Let another computer run tests

If your bots write code, a second computer can run its automated tests, so your main one stays free. It needs Docker and nothing else: no second BawtHub, no open port, and bots get no login there.

1. On the other computer, start Docker, run the install line above and choose **Help another computer** (on Windows, type `H`). Type your BawtHub's address as your browser shows it. A 6-digit code appears.
2. In BawtHub, open **Settings > Helper PCs**, choose **Add a PC** and enter the code.
3. Turn on **New work** for it.

That computer calls your BawtHub, never the other way round, so the address has to be one it can open. It receives a copy of the project code, and your BawtHub can use its Docker, which is powerful access: only pair a computer you own.

**Only when idle** waits until nobody has used the keyboard or mouse for 10 minutes. It works on Windows, on a Mac, and on Linux with GNOME or `xprintidle`; other Linux desktops can't tell, so it isn't offered there.

To stop, run the same thing again and choose **Stop helping**, then choose **Remove PC** in BawtHub.

## Forgot your password

Don't reinstall. On the computer that runs BawtHub, open a terminal and run:

```bash
bh reset-password
```

It asks for a new password twice, then shows the address and the email to sign in with. Your chats, bots, settings and passkeys stay. It signs you out on every browser and phone. It resets the owner's password, the account made during setup, and BawtHub has to be running.

If you still know your password, change it under **Settings › You › Account**.

## Update, change settings or remove

When a new release is out, **Settings › Updates** shows it. If there's an **Update to** button, the owner can update from there. You can also run `bh update` or the install line again; your settings, data, custom pins and turned-off parts are kept. The install line's menu also opens BawtHub, changes settings and uninstalls it:

| To… | Run… |
| --- | --- |
| Open BawtHub, or finish setup | `bh open`, or the install line again |
| Try an address again that could not be set up | The install line again, then **Try the address again** |
| Update to the latest release | the install line again and **Update or repair**, or `... \| bash -s -- update` to skip the prompt |
| Start or repair without changing image pins | `bash ~/bawthub/deploy/install.sh install` |
| Change voice, microphone, web tools, port, address, HTTPS, sign-in or host access | `bash ~/bawthub/deploy/install.sh`, then **Change settings** |
| Add the free HTTPS name later | `bash ~/bawthub/deploy/install.sh configure --managed-https` |
| Turn off voice, microphone and web tools | `bash ~/bawthub/deploy/install.sh configure --voice off --microphone off --agent-tools off` |
| Remove containers, keep data and settings | `bash ~/bawthub/deploy/install.sh uninstall` (on Windows: `bh uninstall`, which also offers to remove the Windows parts) |

Updating straight from v0.1.10 or earlier (July 2026) disconnects Claude, because those versions kept its login in a file that is no longer read. Connect Claude again under **Settings › Models**; nothing else is lost.

If an update doesn't start properly, the installer goes back to the version you had. **Changes the update made to the database stay.** Each update first saves a copy of both databases in `~/bawthub/deploy/.update/databases/bawthub` and keeps the last two, or up to four while updates keep failing (an external database needs its own backups). If the disk has less free space than the databases take, the update stops before changing anything and says how much it needs. These copies are erased with the install and don't hold your files, so they don't replace a backup.

Full erase (`uninstall --wipe --confirm TENANT`, where `TENANT` is `bawthub` unless you chose another name) can't be undone. Your backups in `~/bawthub-backups` stay, but local keys are removed. Save your recovery file and any separate safety-copy keys before erasing. If unattended removal detects unsaved keys, it stops unless you explicitly accept their loss with `--lose-backup-keys`. A full erase normally removes the [free HTTPS name](#the-free-https-address) from public DNS. To ask for it back, reinstall BawtHub on the same computer and enter the same name.

If the installer stops, read the next step it shows and the log it points to: on Windows `%LOCALAPPDATA%\BawtHub\install.log`, elsewhere under `~/.local/state/bawthub/`. Don't share setup links, credentials, or unredacted logs or configuration.

## Back up and restore

Turn on a nightly backup, or ask a bot that can use the computer to do it:

```bash
bh backup on --to alex@nas.local:bawthub-backups
```

It makes the first backup right away and proves it can be read back. After that it runs every night at 03:30 and keeps the last 7 (`--at 02:00` and `--keep 14` change that). BawtHub keeps running meanwhile. The computer has to be on; if it was off at that time, the backup runs when it's back.

**Only you can choose where the second copy goes.** Without one, a dead disk or a stolen computer takes the backups with it. `--to` takes a folder on another drive or network share (`/mnt/nas/bawthub`), or one on another computer you can reach with `ssh` without typing a password (`alex@nas.local:bawthub-backups`). The first copy is in `~/bawthub-backups` on this computer. Each backup is complete, so allow room for that many copies. BawtHub only ever deletes backups this installation made: after a reinstall, delete the old ones yourself.

| To… | Run… |
| --- | --- |
| See when the last good backup was | `bh backup status` |
| Make one now | `bh backup run` |
| Prove the newest one can be read back | `bh backup check` |
| Turn it off and keep the backups | `bh backup off` |

While it's on, **Ops › System** has a **Nightly backup** row, and the bell tells you when a night fails or is missed.

A backup holds chats, bots, tasks, settings, saved logins, uploads, avatars, skills and bots’ work folders. It leaves out logs, installed models and the program itself.

**Save your recovery file separately.** In Setup, or as an admin under **Settings › Updates › Recovery file**, download the file, check you can find it, then confirm. Without a browser, run `bh backup key /path/to/new/recovery.txt` on the computer running BawtHub. Choose a new file on private storage outside both backup locations. The command saves the file and confirms it in one step.

The file holds two keys: one opens backups and the other opens saved logins. Keep it in a password manager or on a separate USB drive. Never send it in chat. **If you lose the file and the computer running BawtHub, nobody can recover encrypted backups, including chats.** You can download the file again while the installation still works.

On existing installations, nightly backups continue in the old format until confirmation. After confirmation, new backups and their second copies are encrypted and contain neither key. Older backups, including copies elsewhere, still expose their contents and login key until deleted or expired. Protect those copies. Keep the recovery file for each set of encrypted backups, even after changing keys.

On Windows, run `bh backup` inside the `BawtHub` Linux system (`wsl -d BawtHub`). Another drive is `/mnt/d/...` there.

If BawtHub uses your own PostgreSQL server, `bh backup` can't cover it. Back up both databases there, along with `~/bawthub/deploy/.llm-bawt-secret-key`.

### Restore a backup

Restoring puts everything back to the moment of the backup. **Anything newer is lost**, though it first saves how things are now. BawtHub stops for a few minutes.

```bash
bh backup list
bh backup restore ~/bawthub-backups/bawthub/20260101T033000Z
```

On the same computer, BawtHub uses its local keys. On a new computer, install BawtHub first, copy the backup folder over and run `bh backup restore FOLDER --key-file /path/to/bawthub-recovery.txt`. In a terminal you can also wait for the prompt and enter the file’s path. A mismatched file stops the restore before BawtHub shuts down or replaces data.

Keep the recovery file you used: both keys move to the restored installation. Old unencrypted backups restore without a recovery file; download a fresh file afterwards because the login key has changed. The encrypted safety copy made before restore has its own recovery file on this computer under `deploy/.backup/keys`. Protect it separately before removing the installation.

Afterwards:

- Sign in with your old password. Passkeys only work at the address they were made for.
- The new install keeps its own address and port. Settings from the old installation are kept for reference, not applied.
- If bots were allowed to use the old computer, they are allowed to use this one. Turn that off in BawtHub if you don't want it.

If a restore fails before it switches over, BawtHub starts again unchanged. If it is cut off after that, BawtHub stays stopped, and `bh backup status` gives the command that finishes it. A backup from a newer BawtHub than the one installed is refused: run `bh update` first.

### Put back a copy of the databases

The copies in `.update/databases` hold only the databases. This returns chats, bots, tasks and settings to the moment of the copy; files you uploaded stay as they are. Set `copy` to the folder you want:

```bash
copy=~/bawthub/deploy/.update/databases/bawthub/20260101T120000Z
ls "$copy"/app.dump "$copy"/frontend.dump
docker stop $(docker ps -q --filter label=com.docker.compose.project=bawthub)
docker start bawthub-postgres && sleep 10
docker exec bawthub-postgres dropdb -U llm_bawt --force llm_bawt
docker exec bawthub-postgres createdb -U llm_bawt llm_bawt
docker exec -i bawthub-postgres pg_restore -U llm_bawt -d llm_bawt < "$copy/app.dump"
docker exec bawthub-postgres dropdb -U llm_bawt --force bawthub_frontend
docker exec bawthub-postgres createdb -U llm_bawt bawthub_frontend
docker exec -i bawthub-postgres pg_restore -U llm_bawt -d bawthub_frontend < "$copy/frontend.dump"
bash ~/bawthub/deploy/install.sh install
```

The last line starts BawtHub again, and updates the databases if the installed version is newer than the copy. `ls` has to list both files before you go on.

## Offline release bundles

A full release bundle carries the images too, so the target needs no registry access. Copy the whole `bawthub-release` folder and run `bash ./bawthub-release/install.sh`. The bundle's installer verifies its checksums and serves its images from a temporary local registry. Docker may still download base images such as Redis and PostgreSQL. To update, run a newer bundle's `install.sh`.

## More

- [Deployment guide](../deploy/README.md) and [example tenant configuration](../deploy/tenant.env.example): manual bootstrap, image pins, databases, backups and networking.
- [CPU voice setup](../deploy/README.md#cpu-voice-contract) and [agent tools](../deploy/README.md#agent-tools). CPU speech input is English-only; GPU voice (Moshi) needs an NVIDIA card with at least 12 GB of free memory.
- For an existing install with a shared legacy database, see the [migration guidance](../deploy/README.md#database-separation-and-fresh-schema-initialization).
