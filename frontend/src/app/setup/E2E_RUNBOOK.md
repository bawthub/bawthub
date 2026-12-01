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
- dev (echo): `https://dev.bawthub.com/setup`. Providers are already connected.
  Skip "Save administrator" here (just Continue) — echo already has users.
- fresh tenant: `http://<tenant-host>:3000/` (the operator gives you the host).
  Here you DO save an administrator (`admin` / `Admin`).
  The operator connects a provider beforehand (subscription sign-in or API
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
   `() => { ['bawthub-setup-step','bawthub-setup-first-bot','bawthub-setup-preferences','bawthub-setup-pending-bot'].forEach(k => localStorage.removeItem(k)); location.reload(); }`
3. Snapshot. Expect heading "Welcome to your tenant", "Step 1 of 6", button
   "Start setup".

Step 1 — Welcome
- Click "Start setup". Expect heading "Admin and sign-in", "Step 2 of 6".

Step 2 — Admin
- Fresh tenant: the signed-in owner already counts as a user, so "Continue" may
  already be enabled; if it is disabled, it shows "Save the first administrator
  before continuing." Either way fill Administrator ID `admin`, Display name `Admin`, click "Save administrator", expect text "Administrator profile created." and an enabled Continue button.
- Existing configured tenant (dev): wait for the user-profile check; "Continue" enables without saving another administrator.
- Click "Continue". Expect heading "Connect a provider", "Step 3 of 6".

Step 3 — Providers
- Continue stays disabled while connections load or the lookup fails.
- Select a ready connection in "Bot connection". Expect "Ready to continue
  with <connection>. Other connections are optional." A disconnected
  alternative must not block the chosen ready route.
- If none are ready, report "Connect one provider below to continue" and
  STOP. The operator handles sign-in; the driver never enters credentials.
- Click "Continue". Expect heading "Create your first bot", "Step 4 of 6".

Step 4 — First bot
- Fresh tenant (empty model library): the "Add model" dialog opens by itself,
  with the exact connection chosen in step 3 selected. Other disconnected
  methods are labelled optional and collapsed. Pick a model and add it; it becomes the selected
  model. If you close the dialog, "Choose a model" reopens it.
- Under "1. Model": open the model picker and pick the model the operator
  named (any model on a connected route). Report the model shown as selected.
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
- Click "Continue". Expect heading "Exposure and voice", "Step 5 of 6".

Step 5 — Network
- Leave defaults (private, no domains, voice off). Click "Continue".
- Expect heading "Review and finalize", "Step 6 of 6".

Step 6 — Review
- Expect "Ready to create your bot." (or "Ready to set up your lineup." for the starter lineup). Internal runtime identifiers appear
  only in troubleshooting details. If the bot service isn't answering, report its text verbatim and STOP (the host
  operator runs `./bootstrap.sh verify`).
- Expect "Model" = the model picked in step 4; "Bot" =
  `Setup E2E (setup-e2e)`; the exposure line contains `private` and the voice
  line reads off/none.
- On a fresh tenant with orientation support, "Guide me through BawtHub"
  is checked by default. For the opt-out run on a separate fresh tenant,
  uncheck it and reload: it must stay unchecked. A tenant that already
  has a bot must not show this checkbox.
- Button reads "Create bot and finish" and is enabled.
- Click it. The chosen model's connection is checked freshly before saving.
  On failure, "Review model and connection" returns without losing the draft.
  In Add model, "Connect or fix a connection" / "Check connection again"
  must preserve the selected model and entered context window.
- Expect "Bot created." and then `/chat/setup-e2e`. The saved icon and
  color must also appear after reload. If a red error box appears, copy its
  text verbatim.
- If orientation was accepted, wait for one welcome from the bot asking
  what you want to do, with no repository required. No user message should
  precede it. Reload and confirm there is still only one welcome. If
  orientation was declined, the chat must open without a welcome.
- Run `browser_console_messages` level=error; report count and any messages.

Checklist (report exactly this)
- [ ] Gate redirect (fresh tenant only): root → ...
- [ ] Start clean: Step 1 of 6 rendered
- [ ] Step 2 reached
- [ ] Step 3: provider status line text = "..."
- [ ] Step 3: provider route rows rendered (connected ones = ...)
- [ ] Step 4: model picked = ...
- [ ] Step 4: slug auto-filled = ...
- [ ] Step 4: prompt pre-filled (yes/no)
- [ ] Step 4: name-blank blocker shown + Continue disabled
- [ ] Step 5 reached, Continue works with defaults
- [ ] Step 6: bot readiness line = "..."
- [ ] Step 6 review values = ...
- [ ] Orientation checkbox: absent / checked by default / opt-out survives reload
- [ ] Finalize: result (URL after click / error text)
- [ ] First chat: welcome count before/after reload, and no visible setup message
- [ ] Console errors: count + text
