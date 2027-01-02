# Setup wizard — browser E2E runbook

Purpose: a cheap driver (human or small model) walks `/setup` in a browser and
reports a pass/fail checklist. Byte-level verification (DB rows, chat turn,
cleanup) is done separately with curl/pgq — the driver does NOT do that.

Rules for the driver
- Use `browser_snapshot` (accessibility tree) to find targets; take at most
  ONE screenshot per step and only if a step fails or looks wrong.
- Never type an API key. Never enter a real person's name/email.
- If any step fails, stop, capture console errors (`browser_console_messages`
  level=error), and report exactly what you saw. Do not improvise fixes.
- Report using the checklist at the bottom, verbatim, with PASS/FAIL + a
  one-line observation per item.

Environments
- dev (echo): `https://dev.bawthub.com/setup`. It has users and connections, so
  it opens on Connect.
- fresh tenant: `http://<tenant-host>:3000/` (the operator gives you the host).
  The operator connects the account in the Connect step (a plan sign-in or a
  key); the driver never types a credential.

Fresh tenant: before the driver starts (operator)
- Sign-in comes first. A fresh install has no owner, so the root shows "owner
  setup" asking for a one-time setup code. Bootstrap prints it at the end of
  `up` (`sign-in: open .../setup and enter setup code ...`). The operator
  creates the owner account with that code and signs the browser in; the
  driver gets a signed-in browser and never types the code or a password.
- Browse at the address the install knows. Sign-in accepts only the tenant's
  own origin (`AGENT_ORIGIN`, from `FRONTEND_HOST`/`FRONTEND_PORT`). If the
  browser reaches the tenant some other way (a port forward, a proxy, a VM
  behind NAT), set `LLM_BAWT_PUBLIC_ORIGIN` in `tenant.env` to that exact
  origin and rerun `./bootstrap.sh up`; otherwise sign-in is refused.
- Then, signed in, the driver navigates to the ROOT: the first-run gate must
  redirect to `/setup`. Report the resulting URL as "Gate redirect".

Start clean
1. Navigate to the setup URL.
2. Run `browser_evaluate` with:
   `() => { ['bawthub-setup-step','bawthub-setup-first-bot','bawthub-setup-preferences','bawthub-setup-pending-bot','bawthub-setup-first-job'].forEach(k => localStorage.removeItem(k)); location.reload(); }`
3. Snapshot. Expect "Set up BawtHub", "Step 1 of 4" and the heading "Which of
   these do you already have?". An install without any user starts one step
   earlier, at "Your account" (Step 1 of 5): fill Administrator ID `admin`,
   Display name `Admin` and click "Save and continue".

Step 1 — Connect
- Continue is disabled, with "Pick one to go on."
- "More ways to connect" opens three lists: plans, keys and your own computer.
- Pick each of the five answers in turn, then "Change answer". Each must show
  its own way to connect; "None of these" shows a total to pay once.
- The operator connects one. Expect "Sending a test message…", then
  "<account> is connected", "Your bots will use" a model, and an enabled
  Continue. "Connected" must never show before the test message is answered.
- "Change" lists a few models. Picking one sends it a test message first; one
  that fails leaves the old model in use and says so.
- Reload: the connection must still show as connected.
- Click "Continue". Expect heading "Choose your bots", "Step 2 of 4".

Step 2 — Bots
- Before choosing anything, expect "Start with a companion, one helper, or a
  team." and one helper already chosen. The word "coordinator" may not show.
- Click "Create a custom bot". The model from Connect is already selected.
- Optional: "Add a model" opens the library dialog; if you add one it must
  become the selected model, or show a notice starting "Model added".
- Under "2. Your bot": choose an icon and color; the live avatar preview must
  update. Go Back and Continue, then reload: the identity and other draft
  fields must survive. The default icon is also valid.
- Type Name `Setup E2E`. Expect Bot ID auto-fills to
  `setup-e2e`. Leave Description blank. System prompt must already be
  pre-filled — do not edit it.
- The Continue button must now be enabled with no amber blocker text.
- Negative check: select-all in the Name field and delete (Ctrl+A, Backspace —
  typing an empty string does NOT clear a controlled input), confirm blocker
  text "Give the bot a name." appears and Continue is disabled; retype
  `Setup E2E`.
- Click "Continue". Expect "Step 3 of 4".

Step 3 — Recovery file
- Expect the heading "Save your recovery file". Continue is disabled, with
  "Save the recovery file to go on."
- Click "Download the recovery file", then "I’ve saved it somewhere safe".
  Expect "Saved on <today>" and an enabled Continue. Never open the file in the
  browser or report what is in it.
- With sign-in off there is no download: expect the terminal command instead,
  and an enabled Continue.
- Click "Continue". Expect "Step 4 of 4".

Last step — First job (an install with no bots)
- Expect the heading "What should <bot> keep an eye on?", nothing selected,
  every day at 7:00 AM and this browser's own time zone. If the bot service
  isn't answering, report its text verbatim and STOP (the host operator runs
  `./bootstrap.sh verify`).
- Expect "Type or pick a topic, or choose Nothing yet." and a disabled finish button.
- Pick a topic, reload: the topic, time and zone must survive. The line under
  the time says what each report costs on the chosen model.
- Pick "Nothing yet": the time row must disappear. Then pick a topic again.
- Finish. The chosen model's connection is checked freshly before saving. On
  failure, "Review model and connection" returns without losing the draft or
  the topic.
- Expect `/start`, with the report being written. It must finish without any
  click, and the bot's message in the chat must say what the report says.
- Reload: still one report and one message. Open a source, then Pause, Resume
  and change the time; each must show the saved result.
- The bot must not have signed in to the computer, read its files or looked at
  the network: the page says "Your bots can’t use this computer yet" until
  you allow it.
- The bot's message ends by offering one job. Wait a minute: no task may appear
  and the bot must not start anything. Answer yes: one task is made and started.
- On a second fresh install choose "Nothing yet": expect `/start` with one
  greeting that ends with the same offer, no report and no task.

Last step — Review and finish (an install that already has bots)
- No topic is asked. Expect the bot, model, sign-in and voice lines; finishing
  opens the bot's chat.
- For either ending: if a red error box appears, copy its text verbatim.
- Run `browser_console_messages` level=error; report count and any messages.

Someone to talk to (a third fresh install)
- On Bots, "Someone to talk to" is the first choice. Pick it: no coordinator,
  team or bot list may show. Continue through the recovery file.
- Expect "Meet your companion": the name Luna, four looks and a personality.
  Clear the name: "Enter a name to start chatting." and a disabled button.
- Change all three, reload: they must survive. Click "Start chatting".
- Expect `/chat/<name>` with that look as the bot's picture and 3D avatar, and
  one short hello that asks about the person and offers no work.
- Tools › Bots: memory is on and there is no coordinator role. On OpenRouter, a
  key other than OpenAI's, or a local model it is a chat bot; on a plan sign-in
  or an OpenAI key it runs as an agent.

Checklist (report exactly this)
- [ ] Gate redirect (fresh tenant only): root → ...
- [ ] Start clean: Step 1 of 4 rendered
- [ ] Connect: every answer shows its own way to connect
- [ ] Connect: connected only after a reply; model = ...
- [ ] Connect: still connected after a reload
- [ ] Bots: the Connect model is already selected
- [ ] Bots: slug auto-filled = ...
- [ ] Bots: prompt pre-filled (yes/no)
- [ ] Bots: name-blank blocker shown + Continue disabled
- [ ] First job: nothing selected, 7:00 AM, own time zone, finish disabled
- [ ] First job: choice survives reload; "Nothing yet" hides the time
- [ ] Finish: result (URL after click / error text)
- [ ] Start page: report finished by itself, one report and one message after reload
- [ ] Pause, Resume and change time each show the saved result
- [ ] Computer access is off
- [ ] Someone to talk to: name, look and personality kept; first message is a hello
- [ ] Console errors: count + text
