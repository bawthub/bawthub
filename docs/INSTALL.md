# Installing, updating and removing BawtHub

The [README](../README.md) has the one-line install. This page covers everything else.

## Requirements in detail

- **macOS (Intel or Apple Silicon):** [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/). On Apple Silicon the native arm64 images are used; don't force `linux/amd64`.
- **Linux (amd64 or arm64):** [Docker Engine](https://docs.docker.com/engine/install/) with the [Compose v2 plugin](https://docs.docker.com/compose/install/linux/), usable by your user, plus `curl` and Python 3.9 or newer (`python3 --version`; no packages needed).
- **Windows 10 (2004 or newer) or 11, 64-bit (Intel/AMD):** nothing to install first. The install line lists what it will set up, asks once, and asks Windows for administrator permission once. BawtHub is installed inside WSL (its own `BawtHub` Linux system, `~/bawthub` there), and you open it from Windows at `http://localhost:3000` or from other devices at this PC's address.

Run `docker info` and `docker compose version` to check Docker. Give Docker at least 4 GB of memory; below that, voice replies start off, and below 2 GB the installer stops. The images take about 12 GB for chat and bots, or about 31 GB with voice replies and agent tools. The installer needs at least 15 GB free where Docker keeps images and 5 GB on the install disk. No GPU, Node or PostgreSQL is needed on the host.

## What the install line does

1. Downloads `install.sh` (or `install.ps1`) from the latest GitHub release.
2. Downloads the rest of that same release: the source snapshot, image pins, checksums and `release.sigstore.json`.
3. Checks with [cosign](https://github.com/sigstore/cosign) that every file was signed by this repository's release workflow on `main`. If anything doesn't match, it stops before changing anything.
4. Runs the verified installer, which unpacks BawtHub into `~/bawthub`, pulls each image from GHCR by the digest the signed release pins, starts it and prints the address.
5. Sets up a free HTTPS name for your install, such as `https://hub.bawthub.net`, so phones and computers on your network can use the microphone and passkeys. In a terminal it asks first and lets you pick the name; you can change it later in **Settings > Updates**, under **Address**. The name points at this computer's address on your network; your chats don't pass through it. On a Mac this asks for your password once, to forward port 443. If the name can't be set up, the install still finishes without it.
6. Adds the `bh` command, for example `bh status`, `bh logs` and `bh update`.

On Windows, `install.ps1` first prints what it will do on this PC (only steps not already done) and asks once, then:

- turns on WSL 2 if needed (if Windows needs a restart for that, the install carries on by itself after you sign in);
- adds a Linux system named `BawtHub` (Ubuntu 24.04, checked against Ubuntu's published checksums), separate from any Linux you already have;
- installs Docker Engine in it, and the NVIDIA Container Toolkit when the PC has an NVIDIA card (no Docker Desktop: it only runs while someone is signed in);
- keeps WSL from sleeping when idle and turns on mirrored networking, so other devices can reach BawtHub;
- adds a timer inside the `BawtHub` Linux system that checks every 10 minutes and, when Linux holds more than 2 GB of file cache, gives it back to Windows;
- adds a startup task, `BawtHub (<your user>)`, that starts it at boot with nobody signed in and brings it back within about a minute if it stops (Windows can shut WSL down when you sign out), and a firewall rule for ports 80, 443, 3000 and 8443;
- then runs the steps above inside that Linux system;
- adds a `bh` command to your Windows PATH that runs `bh` inside that Linux system, so `bh status`, `bh chat` and `bh update` work from PowerShell or Command Prompt, including the window you installed from.

To stop BawtHub, run `bh stop`; it stays stopped until `bh start`. `wsl --shutdown` alone doesn't last, because the startup task starts it again. To keep its Linux system off too, disable that task in Task Scheduler and then run `wsl --shutdown`.

Re-running it is safe. Unattended: ``& ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes``.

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
| `--no-managed-https` | Skip the free HTTPS name |
| `--name hub` | Ask for a particular free name, here `hub.bawthub.net` |
| `--host-access off` | Don't let bots reach this computer (see below) |
| `--gpu on` or `--gpu off` | Use the Moshi voice on an NVIDIA GPU, or don't. A first install offers it when your GPU can run it |
| `--cli-only` | Install only the `bh` command, for a BawtHub on another computer |

### What bots can reach

**On a new install, bots can't use the computer you install on until you allow it in BawtHub.** The installer only prepares a login for them. If you allow it, they can run commands and use Docker as your user. That lets them look after BawtHub and work on your projects, but it also means they can change anything you can. Installs from before this choice existed have it on, and the installer says so when it finishes. To leave the login out entirely, add `--host-access off` when you install, or remove it later:

```bash
bash ~/bawthub/deploy/install.sh configure --host-access off
```

That keeps bots off the computer. A bot can still show you a live preview of BawtHub from its own workspace. The preview has its own limited access to the database, without passwords or sign-in data.

## Set up your first bot

1. Open the setup link the installer printed. If you open the address yourself (normally `http://localhost:3000`), enter the one-time setup code from the terminal. Treat both like a password.
2. Create your administrator account.
3. Connect a provider: sign in with a subscription or enter an API key.
4. Choose your bots. **Choose presets** asks what you'll use BawtHub for and suggests a team. **Create a custom bot** makes one: pick its model, then name it.
5. Go through the last steps and select **Finish setup**.
6. Open **Chat**, pick your bot and send a short message. A reply means it's working.

The [user guide](USER_GUIDE.md) covers what to do next.

Keep the install on the local machine or a trusted network; don't expose its ports to the internet. On a plain `http://` LAN address, sign in with your password; passkeys need HTTPS or `localhost`. See [Access and sign-in](../deploy/README.md#access-and-sign-in) before changing the address or adding a reverse proxy.

## Update, change settings or remove

When a new release is out, **Settings › Updates** shows it. If there's an **Update to** button, the owner can update from there. You can also run `bh update` or the install line again; your settings, data, custom pins and turned-off parts are kept. Or run the installed copy without arguments to open its menu:

| To… | Run… |
| --- | --- |
| Update to the latest release | the install line again, or `... \| bash -s -- update` to skip the prompt |
| Start or repair without changing image pins | `bash ~/bawthub/deploy/install.sh install` |
| Change voice, microphone, web tools, port, address, HTTPS, sign-in or host access | `bash ~/bawthub/deploy/install.sh`, then **Change settings** |
| Add the free HTTPS name later | `bash ~/bawthub/deploy/install.sh configure --managed-https` |
| Turn off voice, microphone and web tools | `bash ~/bawthub/deploy/install.sh configure --voice off --microphone off --agent-tools off` |
| Remove containers, keep data and settings | `bash ~/bawthub/deploy/install.sh uninstall` (on Windows: `bh uninstall`, which also offers to remove the Windows parts) |

Updating straight from v0.1.10 or earlier (July 2026) disconnects Claude, because those versions kept its login in a file that is no longer read. Connect Claude again under **Settings › Providers**; nothing else is lost.

If an update doesn't start properly, the installer goes back to the version you had. **Changes the update made to the database stay.** Each update first saves a copy of both databases in `~/bawthub/deploy/.update/databases/bawthub` and keeps the last two, or up to four while updates keep failing (an external database needs its own backups). If the disk has less free space than the databases take, the update stops before changing anything and says how much it needs. These copies are erased with the install, so before a full erase, or for a copy you keep somewhere else, back up both databases and the key that unlocks your saved logins. For a normal install:

```bash
umask 077
docker exec bawthub-postgres pg_dump -U llm_bawt -Fc llm_bawt > bawthub-app.dump
docker exec bawthub-postgres pg_dump -U llm_bawt -Fc bawthub_frontend > bawthub-frontend.dump
cp ~/bawthub/deploy/.llm-bawt-secret-key bawthub-secret-key
```

Those two databases hold chats, bots, tasks, settings and saved logins, but not files. A full erase also deletes these, so copy the ones you want to keep. BawtHub can keep running while you do:

| What | Where |
| --- | --- |
| Files uploaded to chats and cards | volume `bawthub_frontend-storage` |
| Images, sounds and videos bots made | volume `bawthub_app-media` |
| Avatars you added | volume `bawthub_avatar-assets` |
| Skills | volume `bawthub_skill-sources` |
| Bots' work folders and session files | volumes `bawthub_bridge-dev` and `bawthub_bridge-claude` |

```bash
for v in frontend-storage app-media avatar-assets skill-sources bridge-dev bridge-claude; do
  docker run --rm -v "bawthub_$v:/data:ro" alpine:3 tar -czf - -C /data . > "bawthub-$v.tar.gz"
done
```

On Windows, run these inside the `BawtHub` Linux system (`wsl -d BawtHub`), and copy the files out of it before erasing. Keep the key private.

### Put back a copy of the databases

This returns chats, bots, tasks and settings to the moment of the copy; anything newer is lost. Files you uploaded aren't in it and stay as they are. Set `copy` to the folder you want (or to a folder with your own two files, named `app.dump` and `frontend.dump`):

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

Full erase (`uninstall --wipe --confirm TENANT`, where `TENANT` is `bawthub` unless you chose another name) can't be undone. It also gives back the free HTTPS name; only a reinstall on the same computer can take that name again.

If the installer stops, read the next step it shows and the log it points to under `~/.local/state/bawthub/`. Don't share setup links, credentials, or unredacted logs or configuration.

## Offline release bundles

A full release bundle carries the images too, so the target needs no registry access. Copy the whole `bawthub-release` folder and run `bash ./bawthub-release/install.sh`. The bundle's installer verifies its checksums and serves its images from a temporary local registry. Docker may still download base images such as Redis and PostgreSQL. To update, run a newer bundle's `install.sh`.

## More

- [Deployment guide](../deploy/README.md) and [example tenant configuration](../deploy/tenant.env.example): manual bootstrap, image pins, databases, backups and networking.
- [CPU voice setup](../deploy/README.md#cpu-voice-contract) and [agent tools](../deploy/README.md#agent-tools). CPU speech input is English-only; GPU voice (Moshi) needs an NVIDIA card with at least 12 GB of free memory.
- For an existing install with a shared legacy database, see the [migration guidance](../deploy/README.md#database-separation-and-fresh-schema-initialization).
