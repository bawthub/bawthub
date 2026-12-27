import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Circle, Loader2, LockKeyhole, RefreshCw } from "lucide-react";
import { Button, Input, Notice, useSaveSection } from "@/lib/ui";
import { confirmAction } from "@/lib/ui/confirmAction";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import { BotSelect } from "@/lib/bots/BotSelect";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { isPrivateBot } from "@/lib/botTags";
import { useAppStore } from "@/lib/useAppStore";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { nextcloudApi, talkBindingHealth, talkConnectionLabel, talkDisconnectNotice, type TalkBootstrap, type TalkStatus } from "./nextcloudApi";

const field = "grid min-w-0 gap-2 text-body text-white/75";
const pane = "rounded-xl border border-sky-200/[0.12] bg-white/[0.025] p-4";
const message = (error: unknown) => error instanceof Error ? error.message : "Nextcloud setup failed. Try again.";

export default function NextcloudTalkPanel({ onChanged, client = nextcloudApi, scope = "live" }: { onChanged: () => Promise<void>; client?: typeof nextcloudApi; scope?: string }) {
  const queryClient = useQueryClient();
  const STATUS = useMemo(() => ["integration", "nextcloud-talk", scope, "status"], [scope]);
  const ROOMS = ["integration", "nextcloud-talk", scope, "rooms"];
  const BOTS = ["integration", "nextcloud-talk", scope, "bots"];
  const status = useQuery({ queryKey: STATUS, queryFn: client.status, retry: false, staleTime: 0 });
  // Health moves in webhook/outbox paths; the server publishes the
  // `nextcloud_talk` topic on commit, and app:resync repairs gaps. No timer.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: STATUS }); }, {
    stateTopics: ["nextcloud_talk"],
  });
  const { bots } = useBots();
  const colors = useBotColors();
  const account = status.data?.account;
  const connected = !!status.data?.account_connected;
  const rooms = useQuery({ queryKey: [...ROOMS, account?.id], queryFn: client.rooms, enabled: connected, retry: false });
  const installed = useQuery({ queryKey: [...BOTS, account?.id], queryFn: client.bots, enabled: connected, retry: false });
  const [instance, setInstance] = useState<string | null>(null);
  const [login, setLogin] = useState<{ url: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The part of this long panel the last action was in; its answer shows there. */
  const [place, setPlace] = useState<"account" | "room" | "mapping">("account");
  const [roomToken, setRoomToken] = useState("");
  const [botId, setBotId] = useState("");
  const [registration, setRegistration] = useState("");
  const [secret, setSecret] = useState("");
  const [mode, setMode] = useState<"existing" | "install">("existing");
  const [webhook, setWebhook] = useState("");
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [actor, setActor] = useState<string | null>(null);
  const actorId = (actor ?? account?.id ?? "").trim();
  const identity = { user_id: selectedUser, actor_id: actorId };
  // Held in memory only for the reveal; cleared on completion, room/bot change or unmount.
  const [revealed, setRevealed] = useState<{ key: string; value: TalkBootstrap } | null>(null);
  const revealKey = `${roomToken}\u0000${botId}`;
  const reveal = revealed?.key === revealKey ? revealed.value : null;
  const setReveal = (value: TalkBootstrap | null) => setRevealed(value ? { key: revealKey, value } : null);
  const typedInstance = instance !== null && !connected && instance !== (status.data?.instance_url ?? "");
  useSaveSection({
    dirty: typedInstance || !!secret || !!webhook || !!registration || !!reveal,
    discard: () => { setInstance(null); setSecret(""); setWebhook(""); setRegistration(""); setReveal(null); },
  });
  const generation = useRef(0);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const refresh = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: STATUS }), queryClient.invalidateQueries({ queryKey: ROOMS }), queryClient.invalidateQueries({ queryKey: BOTS }), onChanged()]);
  };

  // One poll at a time; closing the panel stops polling without touching the account.
  useEffect(() => {
    if (!login) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (cancelled) return;
      if (Date.now() >= login.expiresAt) { setLogin(null); setError("Authorization expired. Start again when you're ready."); return; }
      try {
        const result = await client.poll();
        if (cancelled) return;
        if (result.status === "connected") {
          setLogin(null); setNotice("Account authorized. Choose an existing room below; its history stays intact.");
          await queryClient.invalidateQueries({ queryKey: STATUS });
          await onChanged();
          return;
        }
      } catch (e) {
        if (cancelled) return;
        setLogin(null); setError(message(e)); return;
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 2500);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [login, queryClient, onChanged, client, STATUS]);

  const startLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    const current = ++generation.current;
    setPlace("account"); setBusy("login"); setError(null); setNotice(null); setLogin(null);
    try {
      const result = await client.login((instance ?? status.data?.instance_url ?? "").trim());
      if (current !== generation.current || !live.current) return;
      setLogin({ url: result.login_url, expiresAt: Date.now() + result.expires_in * 1000 });
    } catch (e) { if (current === generation.current && live.current) setError(message(e)); }
    finally { if (current === generation.current && live.current) setBusy(null); }
  };
  const submitReconnect = async (event: React.FormEvent) => {
    event.preventDefault();
    const pasted = secret;
    setSecret(""); // never keep the secret in component state past submission
    setPlace("room"); setBusy("reconnect"); setError(null); setNotice(null);
    try {
      await client.reconnect(botId, { ...identity, room_token: roomToken, nextcloud_bot_id: Number(registration), secret: pasted });
      setRoomToken(""); setBotId(""); setRegistration("");
      await refresh();
      if (live.current) setNotice("Replies verified and the secret stored encrypted. Send a message in the room to confirm incoming delivery.");
    } catch (e) { if (live.current) setError(message(e)); }
    finally { if (live.current) setBusy(null); }
  };
  const startInstall = async (event: React.FormEvent) => {
    event.preventDefault();
    setPlace("room"); setBusy("install"); setError(null); setNotice(null);
    try {
      const name = bots.find((b) => b.slug === botId)?.name ?? botId;
      const result = await client.bootstrap(botId, { ...identity, room_token: roomToken, webhook_url: webhook.trim(), bot_name: name });
      if (live.current) setReveal(result);
    } catch (e) { if (live.current) setError(message(e)); }
    finally { if (live.current) setBusy(null); }
  };
  const finishInstall = async (event: React.FormEvent) => {
    event.preventDefault();
    setPlace("room"); setBusy("install"); setError(null); setNotice(null);
    try {
      await client.completeBootstrap(botId, Number(registration));
      setReveal(null); setWebhook(""); setRoomToken(""); setBotId(""); setRegistration("");
      await refresh();
      if (live.current) setNotice("Bot installed and replies verified. Send a message in the room to confirm incoming delivery.");
    } catch (e) { if (live.current) setError(message(e)); }
    finally { if (live.current) setBusy(null); }
  };
  const disconnect = async (target: string) => {
    const account = target === "account";
    const name = bots.find((b) => b.slug === target)?.name ?? target;
    if (!(await confirmAction({
      title: account ? "Disconnect your Nextcloud account?" : `Disconnect ${name} from its Talk room?`,
      description: account
        ? "BawtHub's stored Nextcloud account credentials are removed. Existing bot mappings may still receive messages. Your rooms and Nextcloud account stay unchanged."
        : `${name} stops answering there right away, and BawtHub tries to remove it from the room. The room and its message history stay.`,
      confirmLabel: "Disconnect",
    }))) return;
    setPlace(account ? "account" : "mapping"); setBusy(target); setError(null); setNotice(null);
    generation.current++; setLogin(null);
    try {
      let outcome: { text: string; complete: boolean } | null = null;
      if (target === "account") await client.disconnectAccount(); else outcome = talkDisconnectNotice(await client.disconnectBinding(target));
      setRoomToken(""); setBotId("");
      // Remove cached room names/registrations when credentials are removed.
      if (target === "account") { queryClient.removeQueries({ queryKey: ROOMS }); queryClient.removeQueries({ queryKey: BOTS }); }
      await refresh();
      if (!live.current) return;
      if (outcome && !outcome.complete) setError(outcome.text);
      else setNotice(outcome ? outcome.text : "Stored account credentials removed. Rooms and existing bot mappings were not deleted.");
    } catch (e) { if (live.current) setError(message(e)); }
    finally { if (live.current) setBusy(null); }
  };

  const hideCommands = async () => {
    if (await confirmAction({
      title: "Hide the install commands?", description: "They can't be shown again. To install the bot later you'd generate new ones.",
      confirmLabel: "Hide", tone: "warn",
    })) setReveal(null);
  };

  if (status.isPending) return <div role="status" className="flex min-h-36 items-center justify-center gap-2 text-body text-white/60"><Loader2 className="h-4 w-4 animate-spin" />Checking Nextcloud setup…</div>;
  if (status.isError) return <div className="space-y-3"><p role="alert" className="text-body text-amber-100">{message(status.error)}</p><Button variant="secondary" size="lg" loading={status.isFetching} disabled={status.isFetching} onClick={() => void status.refetch()}>Retry connection check</Button></div>;
  const data = status.data;
  const answer = (error || notice) && <Notice tone={error ? "error" : "info"} live>{error ?? notice}</Notice>;
  // The room form is only there while the account is connected; its answer has to outlive it.
  const shownIn = place === "room" && !connected ? "mapping" : place;
  const selectedRoom = rooms.data?.rooms.find((r) => r.token === roomToken);

  return <div className="@container space-y-5">
    <header className="flex flex-col gap-3 @xl:flex-row @xl:items-start @xl:justify-between">
      <div><h3 className="text-title font-semibold text-white/90">Bring your bots into Talk</h3><p className="mt-1 max-w-xl text-body leading-relaxed text-white/60">Connect your account, pick a room, and keep the conversation you already have.</p></div>
      <span className="self-start rounded-full border border-sky-200/15 bg-sky-400/5 px-3 py-1.5 text-caption text-sky-100">Built into BawtHub · no extra service</span>
    </header>
    <SetupProgress status={data} />
    <section className={pane} aria-labelledby="talk-account-title">
      <div className="mb-4 flex items-center gap-2"><LockKeyhole className="h-4 w-4 text-sky-200" /><h4 id="talk-account-title" className="text-body font-semibold text-white/90">1. Authorize your account</h4></div>
      {connected && !login ? <div className="space-y-3">
        <p className="break-words text-reading text-white/90">{account?.display_name}<span className="ml-2 text-body text-white/60">@{account?.id}</span></p>
        <p className="break-all text-body text-white/60">{data.instance_url}</p>
        <p className="text-body text-sky-100">{talkConnectionLabel(data)}</p>
        <Button variant="secondary" size="lg" disabled={!!busy} onClick={() => void disconnect("account")}>Disconnect account</Button>
      </div> : <form onSubmit={(e) => void startLogin(e)} className="space-y-3">
        <label className={field}>Nextcloud address<Input type="url" required autoComplete="url" placeholder="https://cloud.example.com" value={instance ?? data.instance_url ?? ""} onChange={(e) => setInstance(e.target.value)} disabled={!!busy || !!login} className="min-h-11 text-reading" /></label>
        <p className="text-body leading-relaxed text-white/60">Approve access on Nextcloud's own login page. BawtHub stores the resulting app password encrypted; your normal password stays with Nextcloud.</p>
        {!login && <Button type="submit" variant="primary" size="lg" loading={busy === "login"} disabled={!!busy}>Connect Nextcloud</Button>}
      </form>}
      {login && <div className="mt-4 space-y-3 rounded-lg border border-sky-300/20 bg-sky-400/5 p-3">
        <a href={login.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-sky-300 px-4 text-body font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-200">Approve in Nextcloud<ArrowUpRight className="h-4 w-4" /></a>
        <p role="status" className="flex items-center gap-2 text-body text-white/70"><Loader2 className="h-4 w-4 shrink-0 animate-spin" />Waiting for approval. This page updates automatically.</p>
        <Button variant="ghost" size="lg" onClick={() => { generation.current++; setLogin(null); }}>Stop waiting</Button>
      </div>}
      {shownIn === "account" && answer && <div className="mt-4">{answer}</div>}
    </section>

    <section className={pane} aria-labelledby="talk-room-title">
      <h4 id="talk-room-title" className="mb-2 text-body font-semibold text-white/90">2. Reconnect an existing room</h4>
      {!connected ? <p className="text-body leading-relaxed text-white/60">Authorize your account to see your rooms. Nothing is created or replaced automatically.</p> : <div className="space-y-4">
        <div className="flex items-center justify-between gap-2"><p className="text-body text-white/60">Your rooms and message history stay intact.</p><Button variant="ghost" size="lg" aria-label="Refresh rooms" onClick={() => void rooms.refetch()} disabled={rooms.isFetching}><RefreshCw className="h-4 w-4" /></Button></div>
        <LoadError what="Talk rooms" load={rooms} />
        {!rooms.data && rooms.isError ? null : rooms.isPending ? <p role="status" className="text-body text-white/60">Loading your Talk rooms…</p> : <div className="grid gap-4 @[36rem]:grid-cols-2">
          <label className={field}>Nextcloud room<select value={roomToken} onChange={(e) => setRoomToken(e.target.value)} className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-900 px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-sky-300"><option value="">Choose an existing room…</option>{rooms.data.rooms.map((room) => <option key={room.token} value={room.token} disabled={!room.can_moderate}>{room.name}{!room.can_moderate ? " · moderator access needed" : ""}</option>)}</select>{rooms.data.rooms.length === 0 && <span className="text-body text-white/60">This account has no Talk rooms.</span>}</label>
          <div className={field}><span>BawtHub bot</span><BotSelect bots={bots.filter((b) => !isPrivateBot(b))} value={botId} onChange={setBotId} groupByKind size="md" ariaLabel="Choose bot for Nextcloud room" className="min-h-11 w-full justify-between" /></div>
        </div>}
        {selectedRoom && botId && <div className="grid gap-4 @[36rem]:grid-cols-2">
          <label className={field}>Nextcloud user allowed here<Input required autoComplete="off" spellCheck={false} value={actor ?? account?.id ?? ""} onChange={(e) => setActor(e.target.value)} disabled={!!busy} className="min-h-11 text-reading" /></label>
          <div className={field}><span>Answered as BawtHub user</span><p className="flex min-h-11 items-center break-all rounded-lg border border-white/10 px-3 text-reading text-white/85">{selectedUser || "Choose a user first"}</p></div>
          <p className="text-caption leading-relaxed text-white/55 @[36rem]:col-span-2">Only this Nextcloud user's messages reach the bot, and they use your BawtHub memory and history.</p>
        </div>}
        {selectedRoom && botId && <div role="radiogroup" aria-label="How to connect the bot" className="flex flex-wrap gap-2">
          {(["existing", "install"] as const).map((m) => <Button key={m} role="radio" aria-checked={mode === m} variant={mode === m ? "primary" : "secondary"} size="lg" disabled={!!busy} onClick={() => setMode(m)}>{m === "existing" ? "I have the bot's secret" : "Install a new bot registration"}</Button>)}
        </div>}
        {selectedRoom && botId && mode === "install" && (!reveal ? <form onSubmit={(e) => void startInstall(e)} className="space-y-3 rounded-lg border border-sky-300/20 bg-sky-400/5 p-3">
          <p className="text-body text-white/75">BawtHub generates a signing secret and the server commands that install the bot in <strong>{selectedRoom.name}</strong>. Nothing is active until a signed check succeeds.</p>
          <label className={field}>Webhook URL Nextcloud can reach<Input type="url" required autoComplete="off" placeholder="https://bawthub.example.com/webhook/nextcloud" value={webhook} onChange={(e) => setWebhook(e.target.value)} disabled={!!busy} className="min-h-11 text-reading" /></label>
          <Button type="submit" variant="primary" size="lg" loading={busy === "install"} disabled={!!busy || !webhook.trim() || !actorId || !selectedUser}>Generate install commands</Button>
        </form> : <form onSubmit={(e) => void finishInstall(e)} className="space-y-3 rounded-lg border border-amber-200/25 bg-amber-300/[0.04] p-3">
          <p className="text-body font-semibold text-amber-100">Shown once. Copy these now; the secret is not shown again.</p>
          <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/40 p-3 font-mono text-caption text-white/85">{reveal.commands.join("\n")}</pre>
          <ul className="list-disc space-y-1 pl-5 text-caption leading-relaxed text-white/60">{reveal.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          <label className={field}>Bot id from <code>talk:bot:list</code><Input type="number" inputMode="numeric" min={1} required value={registration} onChange={(e) => setRegistration(e.target.value)} disabled={!!busy} className="min-h-11 text-reading" /></label>
          <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" size="lg" loading={busy === "install"} disabled={!!busy || !(Number(registration) > 0)}>Verify and connect</Button><Button variant="ghost" size="lg" disabled={!!busy} onClick={() => void hideCommands()}>Hide commands</Button></div>
        </form>)}
        {selectedRoom && botId && mode === "existing" && <form onSubmit={(e) => void submitReconnect(e)} className="space-y-3 rounded-lg border border-sky-300/20 bg-sky-400/5 p-3">
          <p className="text-body text-white/75">Reconnect <strong>{selectedRoom.name}</strong> using the bot's existing signing secret. BawtHub checks it with one short message in the room before saving anything.</p>
          <div className="grid gap-4 @[36rem]:grid-cols-2">
            <label className={field}>Bot registration<select required value={registration} onChange={(e) => setRegistration(e.target.value)} className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-900 px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-sky-300"><option value="">Choose a registration…</option>{(installed.data?.bots ?? []).map((b) => <option key={b.id} value={b.id}>{b.name || `Registration #${b.id}`}</option>)}</select></label>
            <label className={field}>Signing secret<Input type="password" required autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} disabled={!!busy} className="min-h-11 text-reading" /></label>
          </div>
          <p className="text-caption leading-relaxed text-white/55">Stored encrypted and never shown again. If the check fails, your current setup is unchanged.</p>
          <Button type="submit" variant="primary" size="lg" loading={busy === "reconnect"} disabled={!!busy || !registration || !secret || !actorId || !selectedUser}>Verify and reconnect</Button>
        </form>}
        {shownIn === "room" && answer}
        <ProvisioningNotice status={data} />
        <details className="rounded-lg border border-white/10"><summary className="min-h-11 cursor-pointer px-3 py-3 text-body text-white/75">Existing Nextcloud bot registrations</summary><div className="space-y-2 border-t border-white/10 p-3">
          <LoadError what="Installed bots" load={installed} />
          {!installed.data && installed.isError ? null : installed.isPending ? <p className="text-body text-white/60">Reading installed bots…</p> : installed.data.bots.length === 0 ? <p className="text-body text-white/60">No webhook bots installed.</p> : installed.data.bots.map((bot) => <div key={bot.id} className="rounded-lg bg-white/[0.025] p-3"><p className="text-body font-medium text-white/85">{bot.name}</p><p className="mt-1 break-all font-mono text-caption text-white/60">{bot.url || "No HTTP callback"}</p><p className="mt-1 text-caption text-white/50">Registration #{bot.id} · callback delivery not verified</p></div>)}
        </div></details>
      </div>}
    </section>
    {!connected && <ProvisioningNotice status={data} />}
    {data.bindings.length > 0 && <section className={`${pane} space-y-3`}><h4 className="text-body font-semibold text-white/90">Existing local mappings</h4>{data.bindings.map((binding) => {
      const bot = bots.find((b) => b.slug === binding.bot_id);
      return <div key={binding.bot_id} className="flex flex-col gap-3 rounded-lg border border-white/10 p-3 @xl:flex-row @xl:items-center"><div className="min-w-0 flex-1"><BotChip name={bot?.name ?? binding.bot_id} palette={getPalette(colors, bot?.color)} avatar={bot?.avatar} avatarRender={bot?.avatar_render} /><p className="mt-2 break-all text-caption text-white/60">Room {binding.room_token}{binding.actor_id ? ` · ${binding.actor_id} → ${binding.user_id}` : ""}</p><BindingHealth binding={binding} /></div><Button variant="secondary" size="lg" disabled={!!busy} loading={busy === binding.bot_id} onClick={() => void disconnect(binding.bot_id)}>Disconnect mapping</Button></div>;
    })}</section>}
    {shownIn === "mapping" && answer}
  </div>;
}

export function ProvisioningNotice({ status }: { status: TalkStatus }) {
  if (status.provisioning.available) return null;
  return <Notice tone="warning" title="Bot registration is not ready yet"><p>Account login and room discovery work independently. Automatic bot registration isn't available yet; reconnect a room with its bot's existing signing secret instead.</p><p className="text-caption">No extra service will be required. Existing rooms and registrations remain untouched.</p></Notice>;
}

export function SetupProgress({ status }: { status: TalkStatus }) {
  const steps = [{ title: "Account", done: status.account_connected, detail: status.account_connected ? "Authorized" : "Sign in securely" }, { title: "Room & bot", done: status.bindings.length > 0, detail: status.bindings.length ? "Mapping exists" : "Reuse your room" }, { title: "Message delivery", done: status.delivery_verified, detail: status.delivery_verified ? "Verified" : "Not verified" }];
  return <ol aria-label="Nextcloud setup progress" className="grid grid-cols-1 gap-2 @[36rem]:grid-cols-3">{steps.map((step) => <li key={step.title} className="flex min-w-0 items-center gap-3 rounded-lg border border-white/[0.08] px-3 py-3">{step.done ? <Check className="h-4 w-4 shrink-0 text-sky-200" /> : <Circle className="h-4 w-4 shrink-0 text-white/35" />}<div className="min-w-0"><p className="text-body font-medium text-white/85">{step.title}</p><p className="text-caption text-white/55">{step.detail}</p></div></li>)}</ol>;
}

function BindingHealth({ binding }: { binding: TalkStatus["bindings"][number] }) {
  const health = talkBindingHealth(binding);
  const tone = health.tone === "ok" ? "text-emerald-200" : health.tone === "bad" ? "text-red-200" : "text-amber-100";
  const Icon = health.tone === "ok" ? Check : Circle;
  const when = (v?: string | null) => v ? new Date(v).toLocaleString() : "never";
  return <div className="mt-1 space-y-0.5">
    <p className={`flex items-center gap-1.5 text-caption ${tone}`}><Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />{health.label}</p>
    <p className="text-caption text-white/45">Last incoming {when(binding.last_inbound_at)} · last reply {when(binding.last_outbound_at)}</p>
  </div>;
}
