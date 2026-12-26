import { Loader2 } from "lucide-react";
import type { FirstAdmin } from "./useFirstAdmin";

/** Create the first administrator. */
export function AccountStep({ admin }: { admin: FirstAdmin }) {
  const {
    adminId, setAdminId, adminName, setAdminName, adminEmail, setAdminEmail,
    adminSaving, adminError, saveInitialAdmin,
  } = admin;
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void saveInitialAdmin();
      }}
    >
      <div className="space-y-2">
        <h3 className="text-title font-semibold text-white/85">Create the first administrator</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          This becomes your profile, and you're the administrator. Add a password or passkey for it afterwards under Settings › Profile.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-2 text-body font-medium text-white/75">
          <span>Administrator ID</span>
          <input
            value={adminId}
            onChange={(event) => {
              setAdminId(event.target.value);
            }}
            autoComplete="username"
            required
            placeholder="e.g. alex"
            className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
          />
        </label>
        <label className="space-y-2 text-body font-medium text-white/75">
          <span>Display name</span>
          <input
            value={adminName}
            onChange={(event) => {
              setAdminName(event.target.value);
            }}
            autoComplete="name"
            required
            placeholder="Your name"
            className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
          />
        </label>
      </div>
      <label className="block max-w-xl space-y-2 text-body font-medium text-white/75">
        <span>Email for future sign-in mapping <span className="text-white/40">(optional)</span></span>
        <input
          type="email"
          value={adminEmail}
          onChange={(event) => {
            setAdminEmail(event.target.value);
          }}
          autoComplete="email"
          placeholder="you@example.com"
          className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:ring-2 focus-visible:ring-cyan-300"
        />
      </label>
      <button
        type="submit"
        disabled={adminSaving}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-cyan-300/30 bg-cyan-300/10 px-5 text-reading font-semibold text-cyan-100 transition-colors hover:bg-cyan-300/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {adminSaving && <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
        {adminSaving ? "Saving…" : "Save and continue"}
      </button>
      {adminError && <div role="alert" className="text-body leading-6 text-red-200">{adminError}</div>}
    </form>
  );
}
