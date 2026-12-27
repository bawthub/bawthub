import type { LocalVideoGpuStatus, mediaApi, MediaGenerationRequest, VideoHandoffOffer } from "./mediaApi";
import { asSentence } from "@/lib/asSentence";

type Api = Pick<typeof mediaApi,
  "localVideoGpu" | "resumeLocalVideo" | "offerVideoHandoff" | "confirmVideoHandoff" | "offerVoiceRestore" | "confirmVoiceRestore" | "create">;
export type PendingHandoff =
  | { kind: "video"; offer: VideoHandoffOffer; request: MediaGenerationRequest; user: string }
  | { kind: "voice"; offer: VideoHandoffOffer; user: string };
export type FlowResult = { kind: "submitted" } | { kind: "restoring" } | undefined;

/** Why the GPU can't take a video right now, in words that say what to do next. */
export function blockedReason(status: LocalVideoGpuStatus): string | null {
  if (!status.handoff_available) return "The GPU switch backend isn't loaded yet.";
  if (status.phase === "transitioning" || status.phase === "draining") return "A GPU switch is already running. Wait for it to finish.";
  if (status.phase === "tts_restarting" || status.phase === "tts_sleeping" || status.phase === "tts_waking") {
    return "Moshi text-to-speech is restarting, sleeping or waking. Try again in a moment.";
  }
  if (status.owner === "asleep") return "Moshi text-to-speech is asleep. Wake it (any spoken reply does) before switching the GPU to video.";
  return null;
}

/** One in-flight switch/submission, with no automatic retry after ambiguous errors. */
export class LocalVideoFlow {
  busy = false;
  pending: PendingHandoff | null = null;
  constructor(private api: Api) {}

  async begin(request: MediaGenerationRequest, user: string): Promise<FlowResult> {
    if (this.busy || this.pending) return;
    if (!user) throw new Error("Select your user before switching the GPU.");
    // The allowed sizes come from the provider's capabilities and the server
    // enforces its calibrated profile; no second copy of that list here.
    return this.run(async () => {
      let status = await this.api.localVideoGpu();
      const blocked = blockedReason(status);
      if (blocked) throw new Error(blocked);
      if (status.phase === "recovery_required") status = await this.resume(status, user);
      if (status.owner === "video") {
        await this.api.create(request);
        return { kind: "submitted" };
      }
      if (status.owner === "video_calibration") {
        const reservation = status.calibration_generation;
        if (!Number.isSafeInteger(reservation) || reservation == null || reservation < 0) {
          throw new Error("Calibration reservation is unavailable. Refresh GPU status before submitting.");
        }
        await this.api.create({ ...request, calibration_generation: reservation });
        return { kind: "submitted" };
      }
      const offer = await this.api.offerVideoHandoff(user, status.generation);
      this.pending = { kind: "video", offer, request: { ...request }, user };
      return undefined;
    });
  }

  async beginRestore(user: string): Promise<FlowResult> {
    if (this.busy || this.pending) return;
    if (!user) throw new Error("Select your user before switching the GPU.");
    return this.run(async () => {
      const status = await this.api.localVideoGpu();
      if (status.phase === "transitioning" || status.phase === "draining") throw new Error("A GPU switch is already running. Wait for it to finish.");
      const offer = await this.api.offerVoiceRestore(user, status.generation);
      this.pending = { kind: "voice", offer, user };
      return undefined;
    });
  }

  cancel() { if (!this.busy) this.pending = null; }

  async approve(): Promise<FlowResult> {
    if (this.busy || !this.pending) return;
    const pending = this.pending;
    this.pending = null; // A second click or failed request never replays consent.
    return this.run(async () => {
      if (pending.kind === "voice") {
        await this.api.confirmVoiceRestore(pending.user, pending.offer);
        return { kind: "restoring" };
      }
      const result = await this.api.confirmVideoHandoff(pending.user, pending.offer);
      try {
        await this.api.create({ ...pending.request, calibration_generation: result.generation });
      } catch (error) {
        // The switch itself succeeded; resubmitting reuses the reservation.
        const reason = error instanceof Error ? error.message : "unknown error";
        throw new Error(`The GPU switched to video, but the render wasn't queued: ${asSentence(reason)} Submit the prompt again to retry.`, { cause: error });
      }
      return { kind: "submitted" };
    });
  }

  /**
   * A fence usually means the video worker restarted, not that voice came back.
   * The server re-verifies the live state; only if that fails does the user need Restore voice.
   */
  private async resume(status: LocalVideoGpuStatus, user: string): Promise<LocalVideoGpuStatus> {
    try {
      const resumed = await this.api.resumeLocalVideo(user, status.generation);
      return { ...status, owner: "video", phase: "idle", generation: resumed.generation, last_error: null };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The GPU can't go back to video on its own: ${asSentence(reason)} Use "Restore voice" in the GPU panel, then try again.`, { cause: error });
    }
  }

  private async run(step: () => Promise<FlowResult>): Promise<FlowResult> {
    this.busy = true;
    try {
      return await step();
    } finally {
      this.busy = false;
    }
  }
}

/** Poll until a server-side switch leaves "transitioning" (Moshi can take minutes to load). */
export async function waitForSwitch(
  fetchStatus: () => Promise<LocalVideoGpuStatus>,
  onStatus: (status: LocalVideoGpuStatus) => void,
  { intervalMs = 2500, timeoutMs = 45 * 60_000 } = {},
): Promise<LocalVideoGpuStatus> {
  const deadline = Date.now() + timeoutMs;
  let failures = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      const status = await fetchStatus();
      failures = 0;
      onStatus(status);
      if (status.phase !== "transitioning" && status.phase !== "draining") return status;
    } catch (error) {
      if (++failures >= 5) throw error;
    }
  }
  throw new Error("The switch is still running after 45 minutes. Check the GPU panel before retrying.");
}
