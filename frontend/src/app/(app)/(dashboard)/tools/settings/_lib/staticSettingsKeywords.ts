/**
 * Visible control labels for Settings pages whose controls are hardcoded in
 * page components (TASK-921). Keep in step with the page when a control is
 * added or renamed; the search index reads this list.
 */
export interface StaticSettingsControl {
  label: string;
  detail: string;
}

export const STATIC_SETTINGS_CONTROLS: Record<string, readonly StaticSettingsControl[]> = {
  "/settings/you": [
    { label: "Display name", detail: "Your name as bots see it." },
    { label: "Description", detail: "A short description bots use about you." },
    { label: "Profile attributes", detail: "Facts bots have learned about you; edit or delete them, with confidence." },
    { label: "Refresh profile", detail: "Reload your profile." },
    { label: "Change password", detail: "Set a new sign-in password, on your Account tab." },
  ],
  "/settings/appearance": [
    { label: "Show chat timeline", detail: "Show the timeline beside chat." },
    { label: "Chat display", detail: "How chat messages are displayed." },
    { label: "Bot colors", detail: "Color for each bot; color picker." },
    { label: "Tool chip colors", detail: "Background and text color of tool-call chips." },
    { label: "Readable text", detail: "Text contrast and readability." },
  ],
  "/settings/navigation": [
    { label: "Favorites", detail: "Pinned pages in the nav bar; label, icon, color." },
    { label: "Main menu structure", detail: "Groups, rows, placement and hidden pages in the main menu." },
    { label: "Home launcher", detail: "Launcher cards, columns, card and launcher color." },
    { label: "Home sections", detail: "Edit Home: move, resize, show or hide sections such as bots, needs you, look at, task activity and limits." },
    { label: "Keyboard shortcuts", detail: "Record, edit and delete shortcuts." },
    { label: "Saved versions", detail: "Saved navigation layouts you can restore." },
    { label: "Saved site links", detail: "Custom links with path or URL and exact route matching." },
  ],
  "/settings/models": [
    { label: "Providers", detail: "Model provider accounts and billing keys, authentication, provider URL and setup." },
    { label: "Manage models", detail: "Model records: display name, provider model ID, context window, tool calling." },
    { label: "Pricing for cost estimates", detail: "Input, output, cache read and cache write price per 1M tokens." },
    { label: "Runtime", detail: "Serving config, GGUF filename, Hugging Face repo, compact size." },
    { label: "Advanced provider instructions", detail: "Claude Code system message and advanced overrides." },
  ],
  "/settings/guidance": [
    { label: "Waiting for you", detail: "Suggested changes to your saved preferences; approve or reject each one." },
    { label: "Guidance history", detail: "Suggestions you approved or rejected earlier." },
  ],
  "/settings/mcp-servers": [
    { label: "Add MCP server", detail: "Short name, display name, server URL, transport, sign-in (OAuth, bearer token or none)." },
    { label: "Built-in MCP servers", detail: "MCP servers that come with this installation." },
    { label: "Who can use it", detail: "Choose which bots or tags may use a server's tools." },
    { label: "Sign in, test or remove a server", detail: "Connect a server, list its tools, or delete it with its sign-in and grants." },
  ],
  "/settings/computer-access": [
    { label: "Computer access", detail: "Allow or stop bots signing in to the computer BawtHub runs on." },
  ],
  "/settings/host-access": [
    { label: "Add host", detail: "Label, host, port and login user for a computer bots may reach over SSH." },
    { label: "Test SSH login", detail: "Check whether bots can sign in to a host with this installation's key." },
    { label: "Read host key", detail: "Read and trust a host's SSH key fingerprint." },
    { label: "Authorize or revoke bot key", detail: "Install or remove the bot SSH key on a host." },
    { label: "Turn on SSH on the host", detail: "Instructions for enabling SSH on the target computer." },
  ],
  "/settings/helper-pcs": [
    { label: "New work", detail: "Let another computer take on code tests, or stop sending it new ones." },
    { label: "What can run here", detail: "Focused tests, the full test suite, or both." },
    { label: "Memory limit", detail: "How much of a helper's memory its tests may use." },
  ],
  "/settings/secrets": [
    { label: "Update a bot secret", detail: "Replace a password, API key or token you gave the bots." },
    { label: "Delete a bot secret", detail: "Remove a secret so bot scripts can no longer read it." },
    { label: "Secret expiry", detail: "When a short-lived secret stops working." },
  ],
  "/settings/phone-app": [
    { label: "Download the Android app", detail: "Install BawtHub on your phone from this server." },
    { label: "Phone app version", detail: "Whether the app on this phone is current." },
    { label: "Assistant button", detail: "Which bot the phone's assistant button calls." },
    { label: "iPhone notifications", detail: "The Apple push key this server signs them with." },
  ],
  "/settings/name-service": [
    { label: "Issued names", detail: "Every install name under your domain, with when it was made and last seen." },
    { label: "Suspend or delete a name", detail: "Stop a name resolving and getting certificates." },
    { label: "Blocked words", detail: "Words a requested name may not contain." },
    { label: "Reserved names", detail: "Names kept for you." },
    { label: "Name disclaimer", detail: "The text people see when they pick a public name." },
  ],
  "/settings/updates": [
    { label: "Address", detail: "The web address to open BawtHub at on your network, with Copy." },
    { label: "Rename address", detail: "Choose a new name for this computer's address; the old one keeps forwarding." },
    { label: "Installed version", detail: "The BawtHub release this installation runs and the newest one available." },
    { label: "Update channel", detail: "Stable releases only, or previews too." },
    { label: "Check for updates", detail: "Read the release list now." },
    { label: "What's new", detail: "Release notes for the newest version." },
    { label: "How to update", detail: "The upgrade command to run on the host computer." },
    { label: "Recovery file", detail: "Download the backup encryption key file that opens this installation's locked backups, and confirm it is saved." },
    { label: "Packaged skills", detail: "Skills bundled in the app and agent bridge images, and how to update them." },
  ],
  "/settings/integrations": [
    { label: "Home Assistant", detail: "Weather and home state." },
    { label: "Nextcloud Talk", detail: "Bots in your existing conversations." },
    { label: "Google Keep", detail: "Notes and checklists." },
    { label: "Azure Speech", detail: "Speech services connection." },
    { label: "Object storage", detail: "File and media storage connection." },
    { label: "Releases & deploy", detail: "GitHub release token, release workflow dispatch, GHCR container registry pull." },
    { label: "Code hosting", detail: "GitHub account for repository access." },
    { label: "Search", detail: "X, Brave and Tavily search keys." },
  ],
  "/settings/search": [
    { label: "Default search", detail: "Deep search reads pages; quick search returns links and previews." },
    { label: "Model for sorting results", detail: "The model that picks the most useful findings in a deep search." },
    { label: "Sources", detail: "Turn web, news and social search sources on or off, and test them." },
    { label: "X search", detail: "Off, only when asked, or also for news. X searches are paid." },
  ],
  "/ops/limits": [
    { label: "Usage limits", detail: "Provider quotas, today spent, this month spent, API credit left." },
    { label: "Inactive providers", detail: "Hide or restore providers on quota screens." },
  ],
  "/ops/system": [
    { label: "Monitors", detail: "Services, endpoints and heartbeats: health, outages, who gets woken." },
    { label: "Configure monitors", detail: "Name, group, kind, timeout, expected status, heartbeat, wake, mute, maintenance, critical, monitored." },
    { label: "Reload bot registry", detail: "Reload bot definitions." },
    { label: "Purge bot data", detail: "Delete a bot's stored data." },
    { label: "Clean up orphan partitions", detail: "Drop orphan database partitions." },
  ],
};
