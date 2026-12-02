# Installing, updating and removing BawtHub

The [README](../README.md) has the one-line install. This page covers everything else.

## Requirements in detail

- **macOS (Intel or Apple Silicon):** [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/). On Apple Silicon the native arm64 images are used; don't force `linux/amd64`.
- **Linux (amd64 or arm64):** [Docker Engine](https://docs.docker.com/engine/install/) with the [Compose v2 plugin](https://docs.docker.com/compose/install/linux/), usable by your user, plus `curl` and Python 3.9 or newer (`python3 --version`; no packages needed).
- **Windows 10 (2004 or newer) or 11, 64-bit:** WSL 2 with a Linux distribution (`wsl --install`, then open it once to create your Linux user), and [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) with the WSL 2 engine and **Settings > Resources > WSL integration** turned on for that distribution. The distribution needs `curl` and `python3` (Ubuntu has both). BawtHub is installed inside WSL, in `~/bawthub` there, and you open it from Windows at `http://localhost:3000`.

Run `docker info` and `docker compose version` to check Docker. Allow at least 4 GB of memory for Docker for a core install, and plan for about 15 GB of image space (32 GB with optional parts) plus 5 GB free on the install disk. No GPU, Node or PostgreSQL is needed on the host.

## What the install line does

1. Downloads `install.sh` (or `install.ps1`) from the latest GitHub release.
2. Downloads the rest of that same release: the source snapshot, image pins, checksums and `release.sigstore.json`.
3. Checks with [cosign](https://github.com/sigstore/cosign) that every file was signed by this repository's release workflow on `main`. If anything doesn't match, it stops before changing anything.
4. Runs the verified installer, which unpacks BawtHub into `~/bawthub`, pulls each image from GHCR by the digest the signed release pins, starts it and prints the address.

On Windows, `install.ps1` only checks WSL and Docker and then runs step 1 to 4 inside WSL. It changes nothing on Windows itself.

To install a specific release instead of the latest, use its tag in the address, for example `https://github.com/bawthub/bawthub/releases/download/vX.Y.Z/install.sh`.

## Install options

Pass options after `bash -s --`, for example chat and bots only on a fresh install:

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | bash -s -- install --core-only
```

Add optional parts later with **Change settings**. To install into another folder, set `BAWTHUB_DIR` (use the same value on later runs):

```bash
curl -fsSL https://github.com/bawthub/bawthub/releases/latest/download/install.sh | BAWTHUB_DIR="$HOME/bawthub-second" bash -s -- install --core-only \
  --tenant-name bawthub-second --port 13000 --service-port 18642 --mcp-port 18001 --preview-port 13101
```

`--preview-port` is the first of two coding-preview ports. If a port is busy, the installer names the flag to change. See every option with `bash ~/bawthub/deploy/install.sh --help`.

## Set up your first bot

1. Open the address the installer printed (normally `http://localhost:3000`). A fresh install uses sign-in mode. Use the one-time setup link or code from the terminal to create the first administrator. Treat it like a password.
2. In `/setup`, use **Connect** in the provider step to add an **xAI or OpenAI** API key.
3. In the first-bot step, open **Add model**, choose a route and pick a model from the live list. For xAI Responses, choose **Responses API**, not **Chat API**. If **Context window** is required, enter the model's documented limit in tokens. Then name your bot and select **Create bot and finish**.
4. Open **Chat**, select your bot and send a short message. A reply confirms your provider works.

Keep the install on the local machine or a trusted network; don't expose its ports to the internet. On a plain `http://` LAN address, sign in with your password; passkeys need HTTPS or `localhost`. See [Access and sign-in](../deploy/README.md#access-and-sign-in) before changing the address or adding a reverse proxy.

## Update, change settings or remove

Run the install line again to update to the latest release; your settings, data, custom pins and turned-off parts are kept. Or run the installed copy without arguments to open its menu:

| To… | Run… |
| --- | --- |
| Update to the latest release | the install line again, or `... \| bash -s -- update` to skip the prompt |
| Start or repair without changing image pins | `bash ~/bawthub/deploy/install.sh install` |
| Change voice, microphone, web tools, port, LAN address or sign-in | `bash ~/bawthub/deploy/install.sh`, then **Change settings** |
| Turn off voice, microphone and web tools | `bash ~/bawthub/deploy/install.sh configure --voice off --microphone off --agent-tools off` |
| Remove containers, keep data and settings | `bash ~/bawthub/deploy/install.sh uninstall` |

If new images fail verification, the installer restores the previous pins. **It does not roll back database migrations.** Before a major update or a full erase, back up both databases and the tenant encryption key. Full erase (`uninstall --wipe --confirm TENANT`) is irreversible and asks you to confirm the tenant name.

If the installer stops, read the next step it shows and the log it points to under `~/.local/state/bawthub/`. Don't share setup links, credentials, or unredacted logs or configuration.

## Offline release bundles

A full release bundle carries the images too, so the target needs no registry access. Copy the whole `bawthub-release` folder and run `bash ./bawthub-release/install.sh`. The bundle's installer verifies its checksums and serves its images from a temporary local registry. Docker may still download base images such as Redis and PostgreSQL. To update, run a newer bundle's `install.sh`.

## More

- [Deployment guide](../deploy/README.md) and [example tenant configuration](../deploy/tenant.env.example): manual bootstrap, image pins, databases, backups and networking.
- [CPU voice setup](../deploy/README.md#cpu-voice-contract) and [agent tools](../deploy/README.md#agent-tools). CPU speech input is English-only; GPU voice (Moshi) is an opt-in `GPU=1` overlay.
- [Frontend architecture](../FRONTEND.md). The tenant stack is in [deploy/compose](../deploy/compose/); the [root Compose stack](../docker-compose.yml) is a separate development stack, not the installer.
- For an existing install with a shared legacy database, see the [migration guidance](../deploy/README.md#database-separation-and-fresh-schema-initialization).
