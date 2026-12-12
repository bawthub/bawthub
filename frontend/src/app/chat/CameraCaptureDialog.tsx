"use client";

/**
 * TASK-3068: "Take photo" on desktop. Desktop file pickers never offer the
 * camera, so this opens a live preview (getUserMedia), a shutter, Retake/Use,
 * and a camera switch when more than one is attached. "Use" hands back a JPEG
 * File that the composer attaches like any picked image. Phones keep their
 * native Camera/Files sheet and never show this.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RefreshCw, SwitchCamera, X } from "lucide-react";
import { PopupShell } from "@/lib/ui/PopupShell";

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-label transition focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40";
const PRIMARY = `${BUTTON} border-cyan-300/40 bg-cyan-500/20 font-semibold text-cyan-100 hover:border-cyan-300/60 hover:bg-cyan-500/30 focus-visible:ring-cyan-300/70`;
const SECONDARY = `${BUTTON} border-white/15 text-white/75 hover:border-white/30 hover:bg-white/[0.06] hover:text-white/90 focus-visible:ring-white/40`;

/** True when the browser reports at least one camera. Refreshes on plug/unplug. */
export function useHasCamera(enabled: boolean): boolean {
  const [hasCamera, setHasCamera] = useState(false);
  useEffect(() => {
    const media = enabled && typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!media?.enumerateDevices || !media.getUserMedia) return;
    let alive = true;
    const check = () => {
      media.enumerateDevices()
        .then((devices) => { if (alive) setHasCamera(devices.some((d) => d.kind === "videoinput")); })
        .catch(() => { if (alive) setHasCamera(false); });
    };
    check();
    media.addEventListener?.("devicechange", check);
    return () => {
      alive = false;
      media.removeEventListener?.("devicechange", check);
    };
  }, [enabled]);
  return enabled && hasCamera;
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}

export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access is blocked. Allow the camera for this site in your browser, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found.";
  if (name === "NotReadableError") return "The camera is in use by another app.";
  return "The camera couldn't start.";
}

/** Device label without a trailing USB id, e.g. "FaceTime HD Camera (04f2:b6dd)". */
export function cameraLabel(device: MediaDeviceInfo | undefined): string {
  return (device?.label ?? "").replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "");
}

export function photoFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `photo-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.jpg`;
}

export default function CameraCaptureDialog({
  onClose,
  onCapture,
}: {
  onClose: () => void;
  onCapture: (file: File) => void;
}): React.ReactElement {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeIdRef = useRef<string | undefined>(undefined);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraIndex, setCameraIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [mirrored, setMirrored] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  const shutterRef = useRef<HTMLButtonElement | null>(null);
  const useRefBtn = useRef<HTMLButtonElement | null>(null);

  const deviceId = cameras[cameraIndex]?.deviceId;

  // Start (or restart on switch / Try again) the preview stream.
  useEffect(() => {
    // The first stream reports its own camera; don't restart it for the same one.
    if (deviceId && deviceId === activeIdRef.current && streamRef.current) return;
    // Release the old camera before asking for the next one: some can't be open twice.
    stopStream(streamRef.current);
    streamRef.current = null;
    activeIdRef.current = undefined;
    let alive = true;
    const video: MediaTrackConstraints = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      : { width: { ideal: 1920 }, height: { ideal: 1080 } };
    navigator.mediaDevices.getUserMedia({ video, audio: false })
      .then(async (stream) => {
        if (!alive) { stopStream(stream); return; }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings();
        const activeId = settings?.deviceId;
        activeIdRef.current = activeId;
        // Mirror a user-facing camera like every camera app; the saved photo stays unmirrored.
        setMirrored(settings?.facingMode !== "environment");
        if (track) {
          track.onended = () => {
            if (streamRef.current !== stream) return;
            stopStream(stream);
            streamRef.current = null;
            activeIdRef.current = undefined;
            setReady(false);
            setError("The camera was disconnected.");
          };
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        // Labels and the full list are only available once permission is granted.
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
        if (!alive) return;
        if (!deviceId && devices.length) {
          const idx = Math.max(0, devices.findIndex((d) => d.deviceId === activeId));
          setCameras(devices);
          setCameraIndex(idx);
        } else if (devices.length !== cameras.length) {
          setCameras(devices);
        }
        setReady(true);
      })
      .catch((err) => { if (alive) setError(cameraErrorMessage(err)); });
    return () => { alive = false; };
    // cameras.length is read only to refresh a changed list; it must not restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, attempt]);

  // Release the camera when the dialog closes.
  useEffect(() => () => stopStream(streamRef.current), []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  // Keyboard: Enter takes the photo once the camera is live, then Enter uses it.
  useEffect(() => {
    if (shot) useRefBtn.current?.focus();
    else if (ready) shutterRef.current?.focus();
  }, [ready, shot]);

  const retry = () => { setError(null); setReady(false); setAttempt((n) => n + 1); };
  const switchCamera = () => { setReady(false); setError(null); setCameraIndex((i) => (i + 1) % cameras.length); };

  const takePhoto = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) { setError("The photo couldn't be saved."); return; }
      const file = new File([blob], photoFileName(), { type: "image/jpeg" });
      setShot({ file, url: URL.createObjectURL(blob) });
    }, "image/jpeg", 0.92);
  }, []);

  const acceptPhoto = () => {
    if (!shot) return;
    onCapture(shot.file);
    onClose();
  };

  return (
    <PopupShell label="Take photo" onClose={onClose} presentation="sheet"
      overlayClassName="bg-slate-950/75" panelClassName="border-white/15 bg-slate-900/95 p-3 shadow-2xl backdrop-blur sm:p-4">
      <div className="flex w-full flex-col gap-3 sm:w-[min(40rem,90vw)]">
        <div className="flex items-center justify-between">
          <h2 className="text-label font-semibold text-white/90">Take photo</h2>
          <button type="button" onClick={onClose} className={SECONDARY} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative aspect-video max-h-[60vh] w-full overflow-hidden rounded-xl bg-black">
          <video ref={videoRef} muted playsInline aria-label="Camera preview"
            className={`h-full w-full object-contain ${mirrored ? "-scale-x-100" : ""} ${shot ? "hidden" : ""}`} />
          {shot && <img src={shot.url} alt="Photo just taken" className="h-full w-full object-contain" />}
          {!ready && !error && !shot && (
            <p className="absolute inset-0 flex items-center justify-center text-label text-white/60">Starting camera…</p>
          )}
          {error && (
            <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center text-label text-amber-200">
              <p>{error}</p>
              <button type="button" className={SECONDARY} onClick={retry}>
                <RefreshCw className="h-4 w-4" /> Try again
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {!shot && cameras.length > 1 && (
              <button type="button" className={SECONDARY} disabled={!ready && !error} onClick={switchCamera}
                title={`Switch camera (now: ${cameraLabel(cameras[cameraIndex]) || `camera ${cameraIndex + 1}`})`}>
                <SwitchCamera className="h-4 w-4" /> Switch camera
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {shot ? (
              <>
                <button type="button" className={SECONDARY} onClick={() => setShot(null)}>
                  <RefreshCw className="h-4 w-4" /> Retake
                </button>
                <button ref={useRefBtn} type="button" className={PRIMARY} onClick={acceptPhoto} autoFocus>
                  Use photo
                </button>
              </>
            ) : (
              <button ref={shutterRef} type="button" className={PRIMARY} onClick={takePhoto} disabled={!ready}>
                <Camera className="h-4 w-4" /> Take photo
              </button>
            )}
          </div>
        </div>
      </div>
    </PopupShell>
  );
}
