"use client";

import { useEffect, useRef, useState } from "react";
import * as PIXI from "pixi.js";
import { containFraming, type ModelBounds } from "./containFraming";
import { attachLive2DEmotes, type EmoteModel } from "./live2dEmotes";
// cubism4-only entry — our salvaged models are all moc3 (Cubism 4). Importing
// the combined "." entry registers the Cubism 2 factory too, which throws at
// runtime ("requires live2d.min.js") since we don't ship the Cubism 2 core.
//
// The library registers its Cubism runtime at MODULE-EVAL time and needs
// window.Live2DCubismCore to already exist — so we can't statically import it
// (that would eval before the core script loads). Instead we dynamically
// import() it after loadCubismCore() resolves. Type-only import is erased at
// build time, so it doesn't trigger eval.
import type { Live2DModel as Live2DModelClass } from "pixi-live2d-display-lipsyncpatch/cubism4";

type Live2DModelInstance = InstanceType<typeof Live2DModelClass>;

export interface Live2DModelConfig {
  name: string;
  path: string;
  kScale?: number;
  initialXshift?: number;
  initialYshift?: number;
  /**
   * Base framing zoom for THIS model (default 1.7). Full-body models (e.g.
   * VTube exports) frame the head too high at the default and need a lower
   * value; the user's per-model pinch zoom still multiplies on top of this.
   */
  fitZoom?: number;
  idleMotionGroupName?: string;
  emotionMap?: Record<string, number>;
  /** Shipped .exp3.json files the model3.json omits, relative to it (TASK-533). */
  expressionFiles?: string[];
}

/**
 * TASK-533: VTube exports ship expressions their model3.json doesn't list.
 * Load the settings JSON with those added so expression() can reach them;
 * any fetch problem falls back to the plain path.
 */
async function modelSource(config: Live2DModelConfig): Promise<string | Record<string, unknown>> {
  const extra = config.expressionFiles ?? [];
  if (!extra.length) return config.path;
  try {
    const response = await fetch(config.path);
    if (!response.ok) return config.path;
    const json = await response.json() as { FileReferences?: { Expressions?: { Name: string; File: string }[] } } & Record<string, unknown>;
    const refs = json.FileReferences ?? {};
    const existing = refs.Expressions ?? [];
    const added = extra.map((file) => ({ Name: file.split("/").pop()!.replace(/\.exp3\.json$/i, ""), File: file }));
    return { ...json, FileReferences: { ...refs, Expressions: [...existing, ...added] }, url: config.path };
  } catch {
    return config.path;
  }
}

/** User-controlled framing layered on the base fit (from useAvatarPipStore). */
export interface CanvasTransform {
  zoom: number;
  panX: number;
  panY: number;
}

interface Live2DCanvasProps {
  /** Model config (from /api/avatar/live2d-models). */
  config: Live2DModelConfig;
  /** Returns the currently-active shared TTS output AnalyserNode, or null. */
  getAnalyser: () => AnalyserNode | null;
  /** Per-model zoom/pan on top of the base fit. */
  transform?: CanvasTransform;
  /** Voice uses contain; the floating PIP keeps its existing portrait crop. */
  fit?: "portrait" | "contain";
  /** Register the imperative expression setter so the parent can drive emotes. */
  onReady?: (api: Live2DAvatarApi | null) => void;
}

export interface Live2DAvatarApi {
  /** Apply an expression by index or name (via emotionMap in the parent). */
  setExpression: (id: number | string) => void;
  /** Play a motion group (e.g. idle / tap). */
  playMotion: (group: string, index?: number) => void;
  /**
   * True if the character is drawn (alpha > threshold) at the given VIEWPORT
   * (client) coordinate. Reads one pixel from the WebGL drawing buffer — used by
   * the PIP to make transparent areas click-through while the character stays
   * grabbable. Returns false outside the canvas or before the model is drawn.
   */
  hitTest: (clientX: number, clientY: number) => boolean;
}

// The optional, operator-supplied Cubism 4 runtime is loaded only for a Live2D model.
const CUBISM_CORE_SRC = "/api/avatar/live2d-core.js";
let cubismCorePromise: Promise<void> | null = null;

function hasCubismCore(): boolean {
  return Boolean((window as Window & { Live2DCubismCore?: unknown }).Live2DCubismCore);
}

function loadCubismCore(): Promise<void> {
  if (hasCubismCore()) return Promise.resolve();
  if (cubismCorePromise) return cubismCorePromise;
  cubismCorePromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const unavailable = () => {
      script.remove();
      reject(new Error("The optional Live2D Cubism Core is missing or unavailable"));
    };
    script.src = CUBISM_CORE_SRC;
    script.async = true;
    script.onload = () => {
      if (hasCubismCore()) resolve();
      else unavailable();
    };
    script.onerror = unavailable;
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    cubismCorePromise = null;
    throw error;
  });
  return cubismCorePromise;
}

// Idle isn't static — motion-less models get a procedural idle (blink/drift), so
// the idle cap has to be high enough that continuous low-freq motion doesn't
// judder and a ~130ms blink gets enough frames to read smoothly (24fps ≈ 3).
const IDLE_FPS = 24;
const SPEAKING_FPS = 30;

// Priority-ordered mouth-open parameter ids to probe for when a model doesn't
// declare a LipSync group (many of our salvaged models leave it empty). Covers
// Cubism 4 (ParamMouthOpenY), Cubism 2 exports (PARAM_MOUTH_OPEN_Y), and the
// vowel-form mouth used by some models (ParamA).
const MOUTH_PARAM_CANDIDATES = [
  "ParamMouthOpenY",  // standard Cubism 4 open axis
  "PARAM_MOUTH_OPEN_Y", // Cubism 2 export naming
  "ParamMouthOpen",
  "ParamMouthA",      // 'ah' vowel openness (Mao)
  "ParamA",           // vowel-form mouth (mao_pro)
  "ParamMouthUp",     // last resort — lip-corner, not true open
];

/**
 * Resolve which parameter id(s) drive this model's mouth. Prefer the model's
 * declared LipSync group; if it's empty, probe the real parameter list for a
 * known mouth-open candidate, then any id that looks like one. Returns [] if
 * nothing plausible exists (model simply can't lip-sync). Hardcoding a single
 * id (the old bug) silently no-op'd every model that names its mouth param
 * differently (epsilon, mao_pro) or declares none (lumi, Mao, Mark, Rice…).
 */
function resolveMouthParamIds(model: Live2DModelInstance): string[] {
  const out: string[] = [];
  try {
    const declared = (
      model.internalModel.settings as unknown as { getLipSyncParameters?: () => string[] }
    ).getLipSyncParameters?.();
    if (declared?.length) out.push(...declared);
  } catch { /* noop */ }

  if (!out.length) {
    const ids = getParamIds(model);
    const hit = MOUTH_PARAM_CANDIDATES.find((c) => ids.includes(c));
    if (hit) out.push(hit);
    else out.push(...ids.filter((i) => /mouth.*open|open.*mouth/i.test(i)));
  }
  return [...new Set(out)];
}

/** The model's live parameter id list (from the Cubism core model). */
function getParamIds(model: Live2DModelInstance): string[] {
  try {
    return (
      (model.internalModel.coreModel as unknown as {
        _model?: { parameters?: { ids?: string[] } };
      })._model?.parameters?.ids
    ) ?? [];
  } catch {
    return [];
  }
}

/**
 * Build a per-frame idle animator for models that ship NO idle motion / eye
 * blink. VTube Studio exports (demongirl, wuthering, …) declare empty EyeBlink
 * groups and reference no `.motion3.json`, so pixi-live2d-display's default
 * Breath is the ONLY thing moving them: a mechanical never-blinking sine bob
 * that lands square in the uncanny valley. This adds randomized blinking, eye
 * saccades, and detuned head/body drift — all gated on capability so authored
 * models (Haru/Hiyori, which carry their own idle motions + EyeBlink group) are
 * left completely alone.
 *
 * Runs inside `afterMotionUpdate` (params are freshly reset for the frame there,
 * so `add*` is per-frame-relative, not accumulating). Blink uses `set` (absolute,
 * we're the sole driver); drift/saccade use `add` so they layer over the base.
 */
// Speaking-liveliness dial. VTuber rigs ship no "talk" motion (they'd get it
// from live face-tracking), so while she speaks we synthesize a gentle gestural
// head/body motion — a normalized/tamed take on lumi's (very lively) idle — so
// she reads as animated-while-talking, not a static head over a moving mouth.
// 0 = off (static while talking), 1 = default, >1 = livelier. Bounded + eased
// via the smoothed gaze factor so it never reintroduces the "floating sway".
const SPEAK_GAIN = 1.4;

function buildIdleAnimator(
  model: Live2DModelInstance,
  config: Live2DModelConfig,
  getSpeaking: () => boolean,
  getEnergy: () => number,
): (now: number) => void {
  const ids = getParamIds(model);
  const has = (id: string) => ids.includes(id);
  const core = model.internalModel.coreModel as {
    setParameterValueById?: (id: string, v: number) => void;
    addParameterValueById?: (id: string, v: number) => void;
    getParameterValueById?: (id: string) => number;
  };
  const im = model.internalModel as unknown as {
    eyeBlink?: unknown;
    motionManager?: { definitions?: Record<string, unknown[] | undefined> };
  };

  const idleGroup = config.idleMotionGroupName || "Idle";
  const authoredIdle =
    Array.isArray(im.motionManager?.definitions?.[idleGroup]) &&
    (im.motionManager!.definitions![idleGroup]!.length ?? 0) > 0;
  // Blink ourselves only when nothing else does: no authored idle motion (which
  // carries its own blink keyframes) and no library eyeBlink manager (empty
  // EyeBlink group), and the model exposes eye-open params.
  const canBlink = !authoredIdle && !im.eyeBlink && (has("ParamEyeLOpen") || has("ParamEyeROpen"));
  // Only synthesize head/body drift + wandering saccades when nothing authored is
  // animating the pose — otherwise we'd fight the model's own idle motion.
  const canDrift = !authoredIdle;
  const canGaze = has("ParamEyeBallX") || has("ParamEyeBallY");

  const s = {
    last: 0,
    clock: 0,
    nextBlink: 700 + Math.random() * 2500, // ms until first blink
    blink: -1, // >=0 = elapsed ms within an active blink, else idle
    eyeX: 0,
    eyeY: 0,
    tgtX: 0,
    tgtY: 0,
    nextSaccade: 1200 + Math.random() * 2000,
    gaze: 0, // 0 = idle wandering, 1 = eye contact (smoothed toward speaking)
  };
  const BLINK_MS = 130;

  return (now: number) => {
    if (!s.last) s.last = now;
    const dt = Math.min(64, now - s.last); // clamp big gaps (tab resume)
    s.last = now;
    s.clock += dt;
    const t = s.clock / 1000;
    const set = (id: string, v: number) => { if (has(id)) core.setParameterValueById?.(id, v); };
    const add = (id: string, v: number) => { if (has(id)) core.addParameterValueById?.(id, v); };

    if (canBlink) {
      if (s.blink < 0) {
        s.nextBlink -= dt;
        if (s.nextBlink <= 0) s.blink = 0;
      } else {
        s.blink += dt;
        const p = s.blink / BLINK_MS;
        const open = p >= 1 ? 1 : Math.abs(1 - 2 * p); // 1 → 0 → 1
        set("ParamEyeLOpen", open);
        set("ParamEyeROpen", open);
        if (s.blink >= BLINK_MS) {
          s.blink = -1;
          s.nextBlink = 1800 + Math.random() * 4200; // randomized interval
        }
      }
    }

    // Gaze: ease toward 1 while speaking (eye contact), back to 0 when idle.
    // ~0.2s ease so it doesn't pop when a voice turn starts/ends.
    s.gaze += ((getSpeaking() ? 1 : 0) - s.gaze) * Math.min(1, dt / 200);

    if (canDrift) {
      // Detuned sine pairs per axis so the drift never audibly loops (the plain
      // single-sine default Breath is exactly what reads as robotic). Steady the
      // head a little while speaking so she reads as attentive, not fidgety.
      const calm = 1 - 0.4 * s.gaze;
      add("ParamAngleX", (3 * Math.sin(t * 0.37) + 1.5 * Math.sin(t * 0.11)) * calm);
      add("ParamAngleY", (2 * Math.sin(t * 0.29) + 1.0 * Math.sin(t * 0.09)) * calm);
      add("ParamAngleZ", 1.5 * Math.sin(t * 0.23) * calm);
      add("ParamBodyAngleX", 1.5 * Math.sin(t * 0.19) * calm);

      // Wandering eye saccades: flick to a fresh fixation point, then hold. The
      // gaze pass below pulls these back to center while speaking.
      s.nextSaccade -= dt;
      if (s.nextSaccade <= 0) {
        s.tgtX = (Math.random() * 2 - 1) * 0.7;
        s.tgtY = (Math.random() * 2 - 1) * 0.5;
        s.nextSaccade = 1400 + Math.random() * 2800;
      }
      const k = Math.min(1, dt / 60); // ballistic snap
      s.eyeX += (s.tgtX - s.eyeX) * k;
      s.eyeY += (s.tgtY - s.eyeY) * k;
      add("ParamEyeBallX", s.eyeX);
      add("ParamEyeBallY", s.eyeY);
    }

    // Speaking liveliness — runs for EVERY model, layered via `add` over the
    // idle pose, scaled by the smoothed gaze/speaking factor so it eases in while
    // she talks and out when she stops. A person speaking NODS (forward/back head
    // pitch) and leans slightly — they don't sway their head side to side. So we
    // drive ParamAngleY (nod) + ParamBodyAngleY (torso lean), NOT yaw/roll. The
    // amplitude tracks the live speech envelope (louder syllables → bigger nods)
    // so it reads as actual talking, not a metronome. The body lean also feeds
    // the Cubism physics sim, so her hands/sleeves get natural secondary sway for
    // free (she has no arm bones to pose directly). Never touches the mouth
    // (lip-sync) or eyeballs (the gaze pass below).
    if (s.gaze > 0.01) {
      const g = s.gaze * SPEAK_GAIN;
      const energy = Math.min(1, getEnergy()); // 0..1 mouth-open envelope
      // Nod: base cadence between words + emphasis dips on louder speech.
      const nod = (1.2 + 3.0 * energy) * (0.62 * Math.sin(t * 3.3) + 0.38 * Math.sin(t * 5.1));
      add("ParamAngleY", nod * g);
      // Subtle torso lean forward/back (drives hand/sleeve physics too).
      add("ParamBodyAngleY", (0.7 + 1.6 * energy) * Math.sin(t * 2.1) * g);
      // A touch of breath swell so the whole body feels engaged while talking.
      add("ParamBreath", 0.12 * energy * g);
    }

    // Eye contact — runs for EVERY model (procedural drift OR authored idle),
    // last, so it layers over whatever set the eyes. Scales the current eyeball
    // value toward 0 (= looking at the viewer) by the gaze factor: fully centered
    // while speaking, untouched when idle. Uses get→set (not add) so it can pull
    // an authored motion's eye animation to center too.
    if (canGaze && s.gaze > 0.01 && core.getParameterValueById) {
      const g = s.gaze;
      if (has("ParamEyeBallX")) set("ParamEyeBallX", core.getParameterValueById("ParamEyeBallX") * (1 - g));
      if (has("ParamEyeBallY")) set("ParamEyeBallY", core.getParameterValueById("ParamEyeBallY") * (1 - g));
    }
  };
}

/**
 * Self-contained Live2D renderer for the PIP window (TASK-459).
 *
 * Owns one pixi Application / WebGL context per mount, destroyed on unmount.
 * A config change on a live instance only replaces the model on the stage, but
 * the PIP keys its error boundary on `config.path`, so there a model switch
 * remounts this component: the old context is released and a new one made.
 *
 * Behaviors: auto-plays the idle motion group, Cubism eye-blink runs on the
 * model's own cycle, and ParamMouthOpenY is driven from the shared TTS analyser
 * RMS every frame via the model's afterMotionUpdate event (fires after
 * motion/blink write params, before render).
 */
export default function Live2DCanvas({ config, getAnalyser, transform, onReady, fit = "portrait" }: Live2DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const appRef = useRef<PIXI.Application | null>(null);
  const modelRef = useRef<Live2DModelInstance | null>(null);
  // TASK-533: releases the current model's emote catalog + classifier listener.
  const detachEmotesRef = useRef<(() => void) | null>(null);
  const boundsRef = useRef<ModelBounds | null>(null);
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const [appReady, setAppReady] = useState(false);
  // Load failures are rethrown during render so PipErrorBoundary shows its
  // fallback instead of an empty, grabbable box.
  const [loadError, setLoadError] = useState<Error | null>(null);

  // Latest config + analyser accessor, read via refs so the per-frame lip-sync
  // and fit logic never go stale without re-running the model effect.
  const configRef = useRef(config);
  configRef.current = config;
  const getAnalyserRef = useRef(getAnalyser);
  getAnalyserRef.current = getAnalyser;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  // Latest user framing, read via ref so per-frame fit never goes stale.
  const transformRef = useRef<CanvasTransform>(transform ?? { zoom: 1, panX: 0, panY: 0 });
  transformRef.current = transform ?? { zoom: 1, panX: 0, panY: 0 };

  // Lip-sync envelope state: time-domain RMS with an adaptive peak/floor AGC.
  const lipRef = useRef({ time: new Uint8Array(0), peak: 0.06, floor: 0, mouth: 0, lastSpeakTs: 0 });

  // --- Effect A: create the pixi Application once, destroy on unmount. ---
  useEffect(() => {
    let disposed = false;

    function computeMouth(): number {
      const analyser = getAnalyserRef.current();
      const s = lipRef.current;
      if (!analyser) return 0;
      const n = analyser.fftSize;
      if (s.time.length !== n) s.time = new Uint8Array(n);
      // Time-domain (waveform) RMS — LINEAR amplitude that tracks true loudness
      // and real silences. getByteFrequencyData is a compressed dB scale that
      // stays high through continuous speech, which pinned the mouth open.
      analyser.getByteTimeDomainData(s.time);
      let sum = 0;
      for (let i = 0; i < n; i++) { const v = (s.time[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / n);
      const gated = Math.max(0, rms - 0.02); // noise gate
      // Adaptive envelope: a fast peak (opens on onsets) and a slow floor that
      // rises into sustained sound — so a held vowel relaxes back toward closed
      // and true silence (gated≈0) drops the floor and shuts the mouth fully.
      s.peak = Math.max(gated, s.peak * 0.99);
      if (s.peak < 0.06) s.peak = 0.06;
      s.floor += (gated - s.floor) * (gated > s.floor ? 0.04 : 0.4);
      let norm = (gated - s.floor) / Math.max(0.05, s.peak - s.floor);
      norm = Math.min(1, Math.max(0, norm));
      const open = Math.pow(norm, 1.2) * 0.95;
      if (gated > 0.01) s.lastSpeakTs = performance.now();
      return open;
    }

    async function boot() {
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      if (!canvas || !wrap) return;

      try {
        await loadCubismCore();
        await import("pixi-live2d-display-lipsyncpatch/cubism4");
      } catch (e) {
        console.error("[live2d-pip] cubism core / library failed:", e);
        if (!disposed) setLoadError(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      if (disposed) return;

      // Mobile perf: antialias is costly on phone GPUs and barely visible at
      // high dpr, and a dpr-3 phone rendering at 2× is 4× the fill of dpr-1 —
      // cap the resolution lower on narrow screens.
      const dprCap = window.innerWidth < 640 ? 1.5 : 2;
      const app = new PIXI.Application({
        view: canvas,
        autoStart: true,
        backgroundAlpha: 0,
        antialias: false,
        // Keep the drawing buffer after compositing so the parent can read pixel
        // alpha on demand (per-pixel click-through hit-test). Cheap for this
        // small canvas; without it readPixels outside the render call is empty.
        preserveDrawingBuffer: true,
        resolution: Math.min(window.devicePixelRatio || 1, dprCap),
        autoDensity: true,
        width: wrap.clientWidth,
        height: wrap.clientHeight,
      });
      app.ticker.maxFPS = IDLE_FPS;
      appRef.current = app;

      // WebGL context loss (common on iOS under memory pressure): stop the
      // ticker so pixi doesn't keep drawing into a dead context and throw.
      // preventDefault keeps the browser from permanently blocking restore.
      canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        console.warn("[live2d-pip] WebGL context lost — pausing renderer");
        try { appRef.current?.ticker.stop(); } catch { /* noop */ }
      }, { passive: false });
      canvas.addEventListener("webglcontextrestored", () => {
        console.warn("[live2d-pip] WebGL context restored — resuming");
        try { appRef.current?.ticker.start(); } catch { /* noop */ }
      });

      // Per-frame: apply lip-sync mouth param (set after each model update via
      // the model's own afterMotionUpdate; here we also adapt FPS).
      app.ticker.add(() => {
        const a = appRef.current;
        if (!a) return;
        const speakingRecently = performance.now() - lipRef.current.lastSpeakTs < 400;
        const wantFps = speakingRecently ? SPEAKING_FPS : IDLE_FPS;
        if (a.ticker.maxFPS !== wantFps) a.ticker.maxFPS = wantFps;
      });

      // Keep whatever model is loaded fitted when the PIP resizes.
      const resizeObs = new ResizeObserver(() => {
        const a = appRef.current;
        if (!a || !wrap) return;
        a.renderer.resize(wrap.clientWidth, wrap.clientHeight);
        fitCurrentModel();
      });
      resizeObs.observe(wrap);

      // Pause the render loop while the tab/app is hidden (backgrounded or
      // phone locked) so we don't keep deforming the mesh off-screen — frees
      // the main thread and battery. Resumes on return.
      const onVisibility = () => {
        const a = appRef.current;
        if (!a) return;
        if (document.hidden) { try { a.ticker.stop(); } catch { /* noop */ } }
        else { try { a.ticker.start(); } catch { /* noop */ } }
      };
      document.addEventListener("visibilitychange", onVisibility);

      // Expose computeMouth to the model effect via a stable ref hook.
      lipRef.current.mouth = 0;
      (app as unknown as { __computeMouth: () => number }).__computeMouth = computeMouth;

      setAppReady(true);

      // Cleanup captured in the outer return via appRef; observer + listener
      // stored here so the unmount teardown can release them.
      (app as unknown as { __resizeObs: ResizeObserver }).__resizeObs = resizeObs;
      (app as unknown as { __onVisibility: () => void }).__onVisibility = onVisibility;
    }

    void boot();

    return () => {
      disposed = true;
      onReadyRef.current?.(null);
      detachEmotesRef.current?.();
      detachEmotesRef.current = null;
      const app = appRef.current;
      // Tear down the model first.
      const model = modelRef.current;
      try {
        (model?.internalModel as unknown as { removeAllListeners?: () => void })?.removeAllListeners?.();
      } catch { /* noop */ }
      try { model?.destroy({ children: true, texture: true, baseTexture: true }); } catch { /* noop */ }
      modelRef.current = null;
      // Disconnect the resize observer + visibility listener.
      try { (app as unknown as { __resizeObs?: ResizeObserver })?.__resizeObs?.disconnect(); } catch { /* noop */ }
      try {
        const vis = (app as unknown as { __onVisibility?: () => void })?.__onVisibility;
        if (vis) document.removeEventListener("visibilitychange", vis);
      } catch { /* noop */ }
      // Destroy the pixi app + WebGL context. removeView:false — the <canvas> is
      // React-owned and will be removed with the component; letting pixi yank it
      // first races React's own removal.
      try { app?.destroy(false, { children: true, texture: true, baseTexture: true }); } catch { /* noop */ }
      appRef.current = null;
      setAppReady(false);
    };

  }, []);

  // Per-pixel hit-test: is the character drawn (alpha above threshold) at this
  // viewport coordinate? Reads one pixel from the WebGL drawing buffer
  // (preserveDrawingBuffer keeps it valid between frames). Lets the PIP pass
  // clicks through the transparent parts of the box while the character stays
  // grabbable. readPixels' origin is bottom-left, so y is flipped.
  function hitTestAlpha(clientX: number, clientY: number): boolean {
    const app = appRef.current;
    const canvas = canvasRef.current;
    if (!app || !canvas) return false;
    const rect = canvas.getBoundingClientRect();
    const cssX = clientX - rect.left;
    const cssY = clientY - rect.top;
    if (cssX < 0 || cssY < 0 || cssX >= rect.width || cssY >= rect.height) return false;
    const gl = (app.renderer as unknown as { gl?: WebGLRenderingContext }).gl;
    if (!gl) return false;
    const res = app.renderer.resolution || 1;
    const px = Math.max(0, Math.min(gl.drawingBufferWidth - 1, Math.floor(cssX * res)));
    const py = Math.max(0, Math.min(gl.drawingBufferHeight - 1, Math.floor((rect.height - cssY) * res)));
    try {
      const pixel = new Uint8Array(4);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return pixel[3] > 12; // ignore near-transparent antialiased edges
    } catch {
      return false;
    }
  }

  function fitCurrentModel() {
    const app = appRef.current;
    const model = modelRef.current;
    if (!app || !model) return;
    // Use the LOGICAL (CSS-pixel) size, not renderer.width/height. With
    // autoDensity + resolution=min(dpr,2), renderer.width returns the physical
    // backing-store size (CSS × dpr), but display objects live in logical
    // coordinates. Reading the physical size double-scaled + mis-centered the
    // model on high-dpr screens (mobile: giant face jammed in a corner) while
    // looking fine on dpr=1 desktops. app.screen is the logical rect.
    const cw = app.screen.width;

    if (fitRef.current === "contain") {
      // Cache geometry once per model: changing idle poses must not make the
      // camera breathe. Drawable vertices include exports outside canvas bounds.
      if (!boundsRef.current) {
        const im = model.internalModel;
        const core = im.coreModel as { getDrawableOpacity: (index: number) => number };
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (let i = 0; i < im.getDrawableIDs().length; i++) {
          if (core.getDrawableOpacity(i) <= 0) continue;
          const vertices = im.getDrawableVertices(i);
          for (let j = 0; j < vertices.length; j += 2) {
            const point = im.localTransform.apply(new PIXI.Point(vertices[j], vertices[j + 1]));
            left = Math.min(left, point.x); right = Math.max(right, point.x);
            top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
          }
        }
        boundsRef.current = right > left && bottom > top
          ? { x: left, y: top, width: right - left, height: bottom - top }
          : { x: 0, y: 0, width: im.width, height: im.height };
      }
      const t = transformRef.current;
      const framing = containFraming(boundsRef.current, cw, app.screen.height, t.zoom);
      model.anchor.set(0, 0);
      model.scale.set(framing.scale);
      model.position.set(framing.x + t.panX, framing.y + t.panY);
      return;
    }

    // Per-model framing: different Live2D models place the character very
    // differently inside their canvas (Haru/Hiyori fill it; lumi sits low with
    // lots of empty space above). A fixed zoom+anchor mis-frames some models
    // (lumi's face fell out of view). Instead, measure the ACTUAL drawn content
    // via getBounds at scale 1, then scale/position so the character's head +
    // upper torso fill the frame regardless of the model's internal layout.
    // Live2D getBounds() unreliably returns either the full model canvas or a
    // tight mesh (per model), so it can't locate the character. Use the STABLE
    // model canvas size (originalWidth/Height) instead. Fit the model to the
    // overlay WIDTH and anchor at the top-center: the head sits at the top, the
    // torso fills the frame, and the legs overflow below (clipped) — the classic
    // VTuber upper-body framing. HEAD_TRIM shaves a little empty space above the
    // head so models with canvas padding still frame the face near the top.
    const ow = model.internalModel.originalWidth || model.width || 1;
    const oh = model.internalModel.originalHeight || model.height || 1;
    // ZOOM > 1 crops in to head + torso (the model overflows the sides/bottom,
    // clipped) so the face is big enough to watch lip-sync. Using the stable
    // canvas size keeps this predictable across models (no giant-face blowups).
    // BASE_ZOOM is the default framing; the user's per-model zoom multiplies it
    // and panX/panY nudge the character in CSS px (screen-space, so finger drag
    // maps 1:1). Both come from useAvatarPipStore via the transform prop.
    const t = transformRef.current;
    const BASE_ZOOM = configRef.current.fitZoom ?? 1.7;
    const ZOOM = BASE_ZOOM * (t.zoom || 1);
    const HEAD_TRIM = 0.05; // fraction of scaled model height trimmed off the top

    const scale = (cw / ow) * ZOOM;
    model.anchor.set(0.5, 0);
    model.scale.set(scale);
    model.position.set(
      cw / 2 + (configRef.current.initialXshift ?? 0) * scale + (t.panX || 0),
      -oh * scale * HEAD_TRIM + (configRef.current.initialYshift ?? 0) * scale + (t.panY || 0),
    );
  }

  // Re-fit live as the user zooms/pans (transform prop changes each gesture
  // frame). Cheap: just rescales/repositions the already-loaded model.
  useEffect(() => {
    fitCurrentModel();

  }, [transform?.zoom, transform?.panX, transform?.panY, fit]);

  // --- Effect B: load / swap the model in place whenever the path changes. ---
  useEffect(() => {
    if (!appReady) return;
    let cancelled = false;

    async function loadModel() {
      const app = appRef.current;
      if (!app) return;
      const { Live2DModel } = await import("pixi-live2d-display-lipsyncpatch/cubism4");
      if (cancelled) return;

      let model: Live2DModelInstance;
      try {
        const source = await modelSource(configRef.current);
        if (cancelled) return;
        model = await Live2DModel.from(source, {
          autoHitTest: false,
          autoFocus: false,
          autoUpdate: true,
          // Drive model updates from this app's ticker so the FPS cap and the
          // hidden-tab / context-loss pause also throttle motion and physics.
          ticker: app.ticker,
        });
      } catch (e) {
        console.error("[live2d-pip] model load failed:", config.path, e);
        if (!cancelled) setLoadError(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      if (cancelled || !appRef.current) { model.destroy(); return; }

      // Remove the previous model from the shared stage/context.
      const prev = modelRef.current;
      detachEmotesRef.current?.();
      detachEmotesRef.current = null;
      if (prev) {
        try { (prev.internalModel as unknown as { removeAllListeners?: () => void })?.removeAllListeners?.(); } catch { /* noop */ }
        try { app.stage.removeChild(prev as unknown as PIXI.DisplayObject); } catch { /* noop */ }
        try { prev.destroy({ children: true, texture: true, baseTexture: true }); } catch { /* noop */ }
      }

      modelRef.current = model;
      boundsRef.current = null;
      app.stage.addChild(model as unknown as PIXI.DisplayObject);
      fitCurrentModel();
      // getBounds can be empty until the first update; re-fit on the next few
      // frames so the per-model framing lands once geometry is live.
      requestAnimationFrame(() => { if (modelRef.current === model) fitCurrentModel(); });
      setTimeout(() => { if (modelRef.current === model) fitCurrentModel(); }, 120);

      const idle = configRef.current.idleMotionGroupName || "Idle";
      try { model.motion(idle); } catch { /* group may not exist */ }
      detachEmotesRef.current = attachLive2DEmotes(model as unknown as EmoteModel, idle, configRef.current.emotionMap);

      // Resolve which parameter(s) actually drive this model's mouth (declared
      // LipSync group, else a probed candidate) rather than assuming a fixed id.
      const mouthParamIds = resolveMouthParamIds(model);
      if (!mouthParamIds.length) {
        console.warn("[live2d-pip] no mouth parameter found for", config.path, "— lip-sync disabled for this model");
      }

      // Procedural idle life (blink / saccades / drift) for motion-less models.
      // No-op for models that carry their own idle motion + EyeBlink group.
      // Speaking = the lip-sync envelope registered audio very recently → the
      // animator locks the eyes to the viewer (eye contact) while she talks.
      const idleAnimator = buildIdleAnimator(
        model,
        configRef.current,
        () => performance.now() - lipRef.current.lastSpeakTs < 250,
        () => lipRef.current.mouth,
      );

      // Drive idle + lip-sync after motion/blink write params, before render.
      // Writes every resolved mouth id so models that name theirs differently
      // still move.
      const computeMouth = (app as unknown as { __computeMouth: () => number }).__computeMouth;
      const emitter = model.internalModel as unknown as { on: (ev: string, cb: () => void) => void };
      emitter.on("afterMotionUpdate", () => {
        const m = modelRef.current;
        if (!m) return;
        try { idleAnimator(performance.now()); } catch { /* noop */ }
        if (!mouthParamIds.length) return;
        const s = lipRef.current;
        const target = computeMouth();
        // Fast attack, brisk release — a slow release (old 0.25) let the mouth
        // hang open between syllables.
        s.mouth += (target - s.mouth) * (target > s.mouth ? 0.6 : 0.45);
        const coreModel = m.internalModel.coreModel as { setParameterValueById?: (id: string, v: number) => void };
        for (const id of mouthParamIds) coreModel.setParameterValueById?.(id, s.mouth);
      });

      onReadyRef.current?.({
        setExpression: (id) => { try { modelRef.current?.expression(id); } catch { /* noop */ } },
        playMotion: (group, index) => { try { modelRef.current?.motion(group, index); } catch { /* noop */ } },
        hitTest: hitTestAlpha,
      });
    }

    void loadModel();
    return () => { cancelled = true; };

  }, [appReady, config.path]);

  if (loadError) throw loadError;

  return (
    <div ref={wrapRef} className="absolute inset-0 overflow-hidden">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
