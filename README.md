# BawtHub

BawtHub is a self-hosted workspace for chatting with multiple AI bots and tracking their work. It keeps conversations, bot memory, and tasks on your installation. You can add voice, avatars, and agent tools as needed. [llm-bawt](https://github.com/bawthub/llm-bawt) runs the bots and connects them to your configured model provider.

## Quick start

### 1. Get Docker ready

- **macOS (Intel or Apple Silicon):** Start [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/). On Apple Silicon, use the native arm64 images; don't force `linux/amd64`.
- **Linux (amd64 or arm64):** Start [Docker Engine](https://docs.docker.com/engine/install/) with the [Compose v2 plugin](https://docs.docker.com/compose/install/linux/) and make sure your user can run Docker commands.

Run `docker info` and `docker compose version` to check that both are ready. Use Bash and allow at least 4 GB of memory for Docker for a core install. Plan for around 15 GB of Docker image space for core or 32 GB with optional parts, plus at least 5 GB free on the installation disk. Docker Desktop's resource limits are separate from your Mac's free memory and disk space.

Use Python 3.9 or newer on the Docker host (`python3 --version`). The installer uses it to reconcile agent workers, even for a core-only install. No Python packages need to be installed on the host.

The installer sets up BawtHub, llm-bawt, Redis, and PostgreSQL with pgvector. For the prebuilt distribution, you don't need a GPU, a separate llm-bawt checkout, or Node or PostgreSQL installed on the host.

### 2. Run the installer

**From a trusted release bundle:** Extract the whole bundle, not just `install.sh`. From the directory containing the extracted `bawthub-release` folder, run:

```bash
bash ./bawthub-release/install.sh
```

Choose **Install**. The CLI verifies the bundle's checksums and loads the included BawtHub images by digest. No GitHub credentials or GHCR login are needed on the target. The bundle is not necessarily air-gapped: Docker may still need to download the temporary registry helper and base service images, including Redis and PostgreSQL.

**From Git:** Clone this repository into the default install directory (skip the clone if it's already there). The installer pulls the pinned images from GHCR by digest; no GitHub or registry login is needed. Then run:

```bash
git clone https://github.com/bawthub/bawthub.git "$HOME/bawthub"
bash "$HOME/bawthub/deploy/install.sh"
```

Both paths use `~/bawthub` by default. If you set `BAWTHUB_DIR` to a different location, use the same value on later runs.

For chat and bots only on a **fresh** install, pass `install --core-only` to the launcher you chose. For example, with a bundle:

```bash
bash ./bawthub-release/install.sh install --core-only
```

Add optional parts later with **Change settings**. If an image wasn't installed from the bundle, the installer pulls its pinned digest from GHCR when you enable the feature.

**Installing beside another tenant?** Pick a separate `BAWTHUB_DIR`, a unique `--tenant-name` (its Docker project), and free ports before the first start. `--preview-port` is the first of two coding-preview ports (the next one is used too):

```bash
BAWTHUB_DIR="$HOME/bawthub-second" bash ./bawthub-release/install.sh install --core-only \
  --tenant-name bawthub-second --port 13000 --service-port 18642 --mcp-port 18001 --preview-port 13101
```

For a Git install, clone into the separate directory and use its `deploy/install.sh` with the same options. If a port is busy, the installer names the flag to change. Later, use the same directory and omit the first-install flags: `BAWTHUB_DIR="$HOME/bawthub-second" bash "$HOME/bawthub-second/deploy/install.sh" install`.

### 3. Set up your first bot

1. On the Docker host, open the address printed by the installer (normally `http://localhost:3000`). A fresh install defaults to sign-in mode. Use the one-time setup link or code from the terminal to create the first administrator. Without a terminal, the installer prints the path to the protected code file instead. Treat the code and its link like a password.
2. In `/setup`, use **Connect** in the provider step to add an **xAI or OpenAI** API key. The model credentials are separate from the GitHub or registry access used to install BawtHub.
3. In the first-bot step, open **Add model**, choose the route you want to use, and select a model from the live list. For xAI Responses, choose **Responses API**, not **Chat API**. If **Context window** is required, enter the model's documented limit in tokens. Select **Add model** to save it, then name your bot and select **Create bot and finish**.
4. Open **Chat**, select your bot, and send a short message. A reply confirms that your provider works; a healthy Docker stack alone doesn't.

Keep the install on the local machine or a trusted network. Do not expose the installer's ports directly to the internet. On a plain `http://` LAN address, use your password; passkeys need HTTPS or `localhost`. See [Access and sign-in](deploy/README.md#access-and-sign-in) before changing the address or setting up a reverse proxy.

## Manage your installation

Run the installer without arguments to open its menu. **Update / repair** offers newer published image pins when available. For a bundle install, get a newer bundle and run its copy of `install.sh`; the installed copy repairs the current release but does not download a newer bundle. For a Git install, run the installed copy; it fetches newer pins from this repository.

| To… | Run… |
| --- | --- |
| Start or repair without changing the current image pins | `bash "$HOME/bawthub/deploy/install.sh" install` |
| Apply a newer bundle without the update prompt | `bash ./bawthub-release/install.sh update` |
| Apply newer published pins from your Git source without the update prompt | `bash "$HOME/bawthub/deploy/install.sh" update` |
| Change voice, microphone, web tools, port, LAN address, or sign-in | Open the menu and select **Change settings**. For scripts, see `bash "$HOME/bawthub/deploy/install.sh" --help`. |
| Turn off voice, microphone, and web tools | `bash "$HOME/bawthub/deploy/install.sh" configure --voice off --microphone off --agent-tools off` |
| Remove containers and keep data and settings | `bash "$HOME/bawthub/deploy/install.sh" uninstall` |

The update path keeps your settings, custom pins, and disabled components. If the new images fail verification, the installer tries to restore the prior pins. **It does not roll back database migrations.** Before a major update or a full erase, back up both databases and the tenant encryption key. Full erase is a separate, irreversible option that asks you to confirm the tenant name.

If the installer stops, read the next step it displays and the log it points to under `~/.local/state/bawthub/`. Don't share setup links, credentials, or unredacted logs or configuration. For an existing installation with a shared legacy database, see the [migration guidance](deploy/README.md#database-separation-and-fresh-schema-initialization) before changing its database configuration.

## Where to go next

- [User guide](docs/USER_GUIDE.md) — chat, bots, and the workspace.
- [Deployment guide](deploy/README.md) and [example tenant configuration](deploy/tenant.env.example) — manual bootstrap, image pins, databases, backups, and network settings.
- [CPU voice setup](deploy/README.md#cpu-voice-contract) and [agent tools](deploy/README.md#agent-tools) — optional speech and tools. CPU speech input is English-only; GPU voice (Moshi) is an opt-in `GPU=1` overlay.
- [Frontend architecture](FRONTEND.md) — the React/Vite UI, Hono server, and state layout. The tenant stack is defined in [deploy/compose](deploy/compose/).
- [License](LICENSE) — Elastic License 2.0.
