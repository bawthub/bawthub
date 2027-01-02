"use client";
/* eslint-disable react-hooks/preserve-manual-memoization -- it asks for stable state setters in every callback; the build has no React Compiler. */

import { avatarVoiceOwner } from "./avatar/pinnedVoice";
import { openAvatarView } from "./chat/voice/speakerClaims";
import { withControlsBase } from "./avatar/modelControls";
import { Canvas } from "@react-three/fiber";
import { AutomationFrameTicker, isAutomatedBrowser } from "./avatar/automationFrameloop";
import { FrameRateTicker, useFrameRate } from "./avatar/frameRate";
import React, { Suspense, useEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore } from "react";
import * as THREE from "three";
import { type ModelSettingsPreset } from "./AvatarSettingsPanel";
import AvatarToolbar, { FRAMINGS, findFraming } from "./AvatarToolbar";
import AvatarControlPanel from "./AvatarControlPanel";
import SceneLighting, { type SceneSettings, defaultSceneSettings, TONE_CURVES } from "./SceneLighting";
import { useVoiceCall } from "./VoiceCallContext";
import { useVoiceCallControls } from "./voiceCallControls";
import { useAppStore } from "@/lib/useAppStore";
import { useAvatarStore, DEFAULT_AVATAR_MODEL } from "./useAvatarStore";
import { useStopReply } from "./chat/turns/useAbortTurns";
import { useVoiceListWanted } from "./VoiceCapability";
import { usePreferences } from "@/lib/preferences";
import { useChatStream } from "./chat/stream/ChatStreamContext";
import { replyTextNow, useNewestReply } from "./chat/useMessageStreamState";
import { useFocusSurface } from "./chat/stream/focusRegistry";
import { useVoicePlaybackStore } from "./chat/voice/voicePlaybackStore";
import { useChatVoicePrefs } from "./chat/voice/useChatVoicePrefs";
import { useChatVoiceControls } from "./chat/useChatVoiceControls";
import { botVoice } from "./chat/voice/botVoice";
import { isAgentBot, useBots } from "@/lib/useBots";
import StandaloneComposer from "./chat/StandaloneComposer";
import DesktopAvatarChrome, { DESKTOP_BAR_HEIGHT } from "./avatar/DesktopAvatarChrome";
import DesktopUpdateNotice from "./avatar/DesktopUpdateNotice";
import DesktopSwitchNotice from "./avatar/DesktopSwitchNotice";
import { useDesktopUpdate } from "./avatar/desktopUpdate";
import { useComputerUse } from "./avatar/computerUse";
import { DESKTOP_AVATAR, getDesktopAvatarBot, startDesktopShellReporter, subscribeDesktopAvatarBot, useAvatarHidden } from "@/lib/desktopMode";
import { useSplitView } from "./chat/useSplitView";
import { avatarChatRemembered, rememberAvatarChat, STUDIO_SIDE_SHIFT, useAvatarPane, useAvatarSplitWide, useStudioSide } from "./avatar/avatarPane";
import AvatarSubtitles from "./avatar/AvatarSubtitles";
import AvatarConversation from "./avatar/AvatarConversation";
import ClipReview from "./avatar/clipReview/ClipReview";
import { useClipBar } from "./avatar/clipReview/ClipReview";

// Re-export types for external consumers (AvatarControlPanel, AvatarSettingsPanel, etc.)
export type {
  MeshInfo, MorphTargetInfo, MaterialInfo, ModelDiscovery,
  AnimationClipConfig, MaterialOverrides,
} from "./avatar/types";

// Re-export constants for external consumers
export { DEFAULT_MATERIAL_OVERRIDES } from "@/lib/avatarSettings";

// Import from refactored modules
import type { Preset, ModelDiscovery, MaterialOverrides, AnimationClipConfig } from "./avatar/types";
import { morphKeysFor, withMorphPreview } from "./avatar/morphPreview";
import { FALLBACK_PRESETS, coveredShare, framingView, mergeCameraPresets } from "./avatar/constants";
import { DEFAULT_MATERIAL_OVERRIDES } from "@/lib/avatarSettings";
import { detectModelType } from "./avatar/utils";
import {
  fetchSettings, saveSettings, fetchPresets, fetchBoneMapping,
  createPresetApi, updatePresetApi, deletePresetApi,
} from "./avatar/persistence";
import { createSettingsSaver } from "./avatar/settingsSaver";
import { parseAvatarPresetChanged } from "@/lib/avatarPresetLive";
import { keepLocked, loadLocks, lockedDiffers, saveLocks, type LookState } from "./avatar/styleLocks";
import { TEMP_PRESET_PREFIX, persistablePresetId, shouldAdoptCreatedPreset } from "./avatar/presetIds";
import AvatarModel, { clearAvatarModelCache } from "./avatar/AvatarModel";
import CameraRig from "./avatar/CameraRig";
import { CameraReadoutText, clearCamera, showCamera, useHasCameraView } from "./avatar/cameraReadout";
import { ownView, rememberView, startingView, startsAtSavedView, viewKeyFor } from "./avatar/rememberedView";
import RendererCleanup from "./avatar/RendererCleanup";
import DrawTimer from "./avatar/DrawTimer";
import { getActiveMotion, subscribeActiveMotion } from "./avatar/clipReview/activeMotion";
import { useBotMoves } from "./avatar/useBotMoves";
import PoseLayer from "./avatar/pose/PoseLayer";
import PoseBar from "./avatar/pose/PoseBar";
import { usePoseMode } from "./avatar/pose/usePoseMode";
import { notifyBotRailBounds } from "./(app)/botRailFill";
import FirstDraw from "./avatar/FirstDraw";
import FullScreenLoader from "./avatar/FullScreenLoader";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import { beginLoad, diedLoading, LOAD_SETTLE_MS } from "./avatar/loadGuard";
import { wantModel } from "./avatar/openModels";
import { dropUploadedShapeKeys, freeDrawing } from "./avatar/modelMemory";
import { avatarToFollow } from "@/lib/avatarModelLive";
import { useBotAvatar } from "./avatar/useBotAvatar";
import AvatarPinNotice from "./avatar/AvatarPinNotice";
import SwitchPlacard from "./avatar/switchReel/SwitchPlacard";
import { useSwitchTurn } from "./avatar/switchReel/useSwitchTurn";
import BoneTestEffect from "./avatar/BoneTestEffect";
import type { CreatureConversation } from "./avatar/creature/useCreatureMotion";
import { randomUuid } from "@/lib/randomUuid";
import DockedQuestion from "./chat/DockedQuestion";
import { usePendingQuestionsHydration } from "./chat/usePendingQuestionsHydration";

// Scene debugging hooks — lazy-loaded, opt-in via ?experimental=1
const LazySceneExposer = React.lazy(() => import("./avatar/SceneExposer"));

const EMPTY_CAMERA_PRESETS: Preset[] = [];
const UNCOVERED = { top: 0, bottom: 0, navPx: 0, boxPx: 0, sheet: false, hint: null as number | null };

// Import warning suppression side-effect
import "./avatar/constants";
import { AvatarEmoteMark, EmoteAnchor } from "./avatar/emotes/AvatarEmote";
import { useStreamingBotIds } from "./chat/stream/useStreamingBotIds";
import type { EmoteKind } from "./avatar/emotes/emoteState";
import { writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { emitAppEvent, onAppEvent } from "@/lib/appEvents";
import { markFailureReported } from "@/lib/requestError";

// ─── Error boundary for model loading failures (404, corrupt file, etc.) ─────

class ModelErrorBoundary extends React.Component<
  { fallback: React.ReactNode; onError?: (error: Error) => void; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: React.ReactNode; onError?: (error: Error) => void; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(error: unknown) {
    // The page says the model couldn't be loaded. Marked here because the canvas
    // reports the error to the window before componentDidCatch runs.
    markFailureReported(error);
    return { hasError: true };
  }
  componentDidCatch(error: Error) {
    console.error("[ModelErrorBoundary] Model failed to load:", error.message);
    this.props.onError?.(error);
  }
  // Reset when children change (e.g. modelPath changes)
  componentDidUpdate(prevProps: { children: React.ReactNode }) {
    if (prevProps.children !== this.props.children && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

// ─── Main viewer component ───────────────────────────────────────────────────

export default function AvatarViewer({ modelPath: initialModelPath }: { modelPath?: string }) {
  // outputAnalyserRef is written by BawtHub during a live realtime voice call;
  // the avatar uses it as a fallback lip-sync source when a call (not the
  // chat streaming voice) is what's speaking.
  const { outputAnalyserRef, callBot, isInCall } = useVoiceCall();
  // The call's spoken reply, for the subtitle (call turns don't use the chat stream).
  const callBotReply = useVoiceCallControls((s) => s.botReply);
  // TASK-3224: the caller's words as they're heard, then during the review
  // countdown (the chat shows these in its transcript; this page has none).
  // Review shows the server's final transcript, as the chat's live bubble does.
  const callHeardAll = useVoiceCallControls((s) => s.pendingSubmit?.text || s.liveUserText || "");
  // Once the reply begins, words here are said over it and not sent yet (TASK-4338).
  const callHeardSent = useVoiceCallControls((s) => s.controls?.conversationPhase === "waiting_llm");
  const chatStream = useChatStream();
  const prefs = usePreferences();
  const selectedBot = useAppStore((s) => s.selectedBot);
  // PHONE-CALL MODEL: during a call the avatar surface stays PINNED to the bot
  // you called (callBot) — its identity, streaming voice, label, and composer
  // all follow the call, not whatever chat you've since navigated to. Falls back
  // to selectedBot when no call is active.
  //
  // TASK-3272: beside a pinned chat (WorkspaceSplitLayout's same condition)
  // the avatar is the pinned bot's, and that chat pane owns the conversation,
  // composer and voice engine; this page mounts neither, so one engine speaks.
  const { bots: voiceBots, isLoading: voiceBotsLoading } = useBots();
  // The Fold's inner screen splits too (avatarPane.ts), pinned or not.
  const wide = useAvatarSplitWide();
  const rootRef = useRef<HTMLDivElement>(null);
  const studioSide = useStudioSide(rootRef);
  const pinnedBot = useSplitView((s) => s.pinnedBot);
  // TASK-3927: a pin that stepped aside doesn't lead this page.
  const pinAside = useAvatarPane((s) => s.aside);
  const pinnedChat = wide && !pinAside && !!pinnedBot && voiceBots.some((b) => b.slug === pinnedBot);
  // TASK-3273: the pane owns the voice only when it is the active bot's chat;
  // a call with A while B is pinned keeps this page's engine for A.
  const owner = avatarVoiceOwner({ callBot, pinnedBot, pinnedChat, selectedBot });
  // TASK-3300: the desktop window follows the bot named in its URL.
  const desktopBot = useSyncExternalStore(subscribeDesktopAvatarBot, getDesktopAvatarBot, () => null);
  const activeBot = desktopBot ?? owner.activeBot;
  // TASK-3500: the desktop window runs in lite mode, so its bot must be on
  // the stream's focus list to keep full transcript frames (voice, lip-sync).
  const desktopUpdate = useDesktopUpdate();
  useComputerUse();
  useFocusSurface(DESKTOP_AVATAR ? activeBot : null);
  // TASK-3300: the desktop chat bar stays shown while a call runs.
  const inCall = useVoiceCallControls((s) => !!s.controls?.inCall);
  // With no pin, the conversation button opens the active bot's real chat:
  // its own pane beside the avatar when wide, else a bottom sheet. Either way
  // that ChatUI owns the composer and voice engine, as a pinned pane does.
  // It reopens the way it was last left on this device and stays as it is when
  // the active bot changes (TASK-3941). The desktop window always starts closed.
  const [conversationOpen, setConversationOpen] = useState(() => !DESKTOP_AVATAR && avatarChatRemembered());
  // Studio (TASK-3135): closed by default. Wide, it opens on the avatar's side
  // and leaves the chat alone; narrow, it covers the conversation sheet until
  // it closes (TASK-3932). It never changes conversationOpen, which is remembered.
  const [panelOpen, setPanelOpen] = useState(false);
  const chatOpen = conversationOpen && !pinnedChat;
  const sheetOpen = chatOpen && !wide;
  const sheetCovered = sheetOpen && panelOpen;
  const paneOwnsVoice = !DESKTOP_AVATAR && (owner.paneOwnsVoice || chatOpen);
  // TASK-3573: an open avatar view always reads its bot's replies, even when
  // a chat tab or the phone is also listening (the desktop window says so
  // with its socket's stage flag).
  useEffect(() => (DESKTOP_AVATAR || !activeBot ? undefined : openAvatarView(activeBot)), [activeBot]);
  const setAvatarPaneBot = useAvatarPane((s) => s.setBot);
  // Published at every width (TASK-3615): the Chat menu's Both layout
  // covers the sheet too; the workspace split still needs the wide query.
  useEffect(() => {
    setAvatarPaneBot(chatOpen && !sheetCovered ? activeBot : null);
  }, [activeBot, chatOpen, sheetCovered, setAvatarPaneBot]);
  useEffect(() => () => setAvatarPaneBot(null), [setAvatarPaneBot]);
  useEffect(() => {
    if (!DESKTOP_AVATAR) rememberAvatarChat(conversationOpen);
  }, [conversationOpen]);
  const openConversation = useCallback(() => {
    setConversationOpen(true);
    if (!wide) setPanelOpen(false);
  }, [wide]);
  // TASK-3595/3615: the Chat menu closes or opens this conversation from outside.
  useEffect(() => useAvatarPane.subscribe((state, prev) => {
    if (state.closeSeq !== prev.closeSeq) setConversationOpen(false);
    if (state.openSeq !== prev.openSeq) openConversation();
  }), [openConversation]);
  const callHeard = isInCall && callBot === activeBot ? callHeardAll : "";
  const selectedUser = useAppStore((s) => s.selectedUser);
  // TASK-3306: the server's open questions, on load and on resync; a pinned
  // chat pane hydrates its own.
  usePendingQuestionsHydration(paneOwnsVoice ? "" : activeBot, selectedUser || null);
  // TASK-2428: the avatar speaks with the active bot's own voice, the same
  // per-bot source chat and the call use (override ?? bot effective voice).
  const activeBotRecord = voiceBots.find((b) => b.slug === activeBot);
  const selectedVoiceId = useChatVoiceControls(
    activeBot, botVoice(activeBotRecord).voice, voiceBotsLoading || !activeBotRecord,
  ).effectiveVoiceId ?? "";
  const { availableModels, modelsLoaded, animationClips: storeAnimationClips, fetchModels, fetchAnimations, bumpPhotoVersion, pendingAnimation, clearPendingAnimation } = useAvatarStore();
  // TASK-4741: what this bot wears: its pin, or the default.
  const botAvatar = useBotAvatar(activeBot ?? "");
  const companion = !initialModelPath && !DESKTOP_AVATAR && activeBot ? activeBot : null;
  const [pickerBot, setPickerBot] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const pickerOwner = activeBot ?? "";
  if (pickerBot !== null && pickerBot !== pickerOwner) setPickerBot(null);
  const firstLook = !!companion && !prefs.loading && !prefs.get(AVATAR_MODEL_PREF_KEY, "") && !botAvatar.pin && !botAvatar.trying && dismissed !== companion;
  const choosing = pickerBot === pickerOwner || firstLook;
  const savedModel = botAvatar.path;
  const [modelPath, setModelPath] = useState(initialModelPath ?? savedModel);
  // TASK-3889: the choice this viewer last acted on; a newer one is followed below.
  const [followedModel, setFollowedModel] = useState(savedModel);
  const localFile = modelPath.startsWith("blob:");
  const modelToFollow = initialModelPath ? null : avatarToFollow(savedModel, followedModel, availableModels, modelsLoaded);
  // Don't start a big download for an avatar the saved choice may replace, even
  // when the choice is slow or fails to arrive: the store retries until it lands.
  const waitingForSavedModel = modelToFollow !== null || (!initialModelPath && prefs.loading);
  // A model whose last load got this page killed waits for the user.
  const [heldModel, setHeldModel] = useState(() => diedLoading());
  const loadHeld = heldModel === modelPath;
  const modelDisplayName = localFile ? "That file" : availableModels.find((m) => m.path === modelPath)?.name ?? modelPath.split("/").pop() ?? modelPath;

  // Set when the model can't load, so the loader stops spinning and says
  // what's missing (TASK-3094).
  const [loadError, setLoadError] = useState<string | null>(null);

  // If the stored model doesn't exist in the available models list, reset to default.
  // This handles cases where a model file was deleted but the selection persists in localStorage.
  // Wait for modelsLoaded so we don't falsely reset against the initial fallback list.
  // queueMicrotask defers the setState calls into a callback (react-hooks rule).
  useEffect(() => {
    if (!modelsLoaded || modelPath.startsWith("blob:")) return;
    const currentExists = availableModels.some((m) => m.path === modelPath);
    if (!currentExists) {
      console.warn(`[AvatarViewer] Selected model "${modelPath}" not found in available models, falling back to default`);
      const fallback = availableModels.find((m) => m.path === DEFAULT_AVATAR_MODEL)?.path ?? availableModels[0]?.path ?? DEFAULT_AVATAR_MODEL;
      // TASK-3658: show the fallback for this load only. The synced choice stays as the user
      // picked it, so a house missing that model doesn't switch every other device too.
      queueMicrotask(() => { setLoadError(null); setModelPath(fallback); });
    }
  }, [availableModels, modelsLoaded, modelPath]);
  const [presets, setPresets] = useState<Preset[]>(FALLBACK_PRESETS);
  const [activePreset, setActivePreset] = useState<Preset>(FALLBACK_PRESETS[0]);
  const hasCameraView = useHasCameraView();
  useEffect(() => clearCamera, []);
  const camVecRef = useRef<{ pos: [number, number, number]; tgt: [number, number, number] } | null>(null);
  // Latest saved camera angles, mirrored into a ref so handleModelDiscovered
  // (a stable callback) can pick a saved override for the initial default snap.
  const cameraPresetsRef = useRef<Preset[]>([]);
  const avatarAnalyserRef = useRef<AnalyserNode | null>(null);
  // Measured height of the shared Composer bottom bar, published as a CSS var
  // so the control panel can inset itself and not collide with it (TASK-426).
  const composerBarRef = useRef<HTMLDivElement>(null);
  const [composerBarHeight, setComposerBarHeight] = useState(0);
  // How much of the canvas the bars and the message box cover, for Full (TASK-4194). `hint`
  // is set while Upper keeps clear of them too: a phone held upright shows its keyboard
  // (TASK-4606), or the clip bar stays on screen over the model (TASK-4212).
  const toolbarRef = useRef<HTMLDivElement>(null);
  const messageBoxRef = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(UNCOVERED);
  /** The clip bar's row while it stays on screen in its usual place (TASK-4212). */
  const [clipRow, setClipRow] = useState<HTMLElement | null>(null);
  /** The phone's open conversation sheet, which the camera keeps her above (TASK-5009). */
  const [sheetEl, setSheetEl] = useState<HTMLDivElement | null>(null);
  const modelShift = panelOpen && studioSide ? STUDIO_SIDE_SHIFT : 0;

  // Loading state
  const [modelLoaded, setModelLoaded] = useState(false);
  // Loaded, posed and on screen: the loader stays until then (TASK-4757).
  const [modelDrawn, setModelDrawn] = useState(false);
  // Remounts the model.
  const [retryKey, setRetryKey] = useState(0);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsTry, setSettingsTry] = useState(0);
  // Incremented when the camera should snap (not lerp) to the active preset
  const [cameraSnapKey, setCameraSnapKey] = useState(0);
  const [canvasKey, setCanvasKey] = useState(0);
  // Hidden until the camera is at its starting view, so the first picture is
  // the saved angle and not the canvas's default one (TASK-3924).
  const modelGroupRef = useRef<THREE.Group>(null);
  const handleCameraPlaced = useCallback((placed: boolean) => {
    if (modelGroupRef.current) modelGroupRef.current.visible = placed;
  }, []);
  const glRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const canvasListeners = useRef<AbortController | null>(null);
  const desktopReporterStop = useRef<(() => void) | null>(null);
  useEffect(() => () => desktopReporterStop.current?.(), []);
  const contextLossRetries = useRef(0);

  // Explicitly free the WebGL context before a remount or on unmount. Chrome
  // caps live contexts (~16); R3F disposes the renderer but does NOT release
  // the GPU context, so without this each remount/navigation leaks a context
  // until the browser force-loses one — the on-load flash loop.
  // Our listeners come off first: the loss event can arrive much later (WebKit)
  // and isn't a crash, and WebKit never frees a canvas that still has a
  // webglcontextlost/restored listener, nor the model it drew (TASK-3889).
  const releaseGl = useCallback(() => {
    const gl = glRef.current;
    glRef.current = null;
    canvasListeners.current?.abort();
    canvasListeners.current = null;
    if (!gl) return;
    // While the context still works: once it is lost, deleting does nothing.
    const scene = sceneRef.current;
    sceneRef.current = null;
    if (scene) freeDrawing(gl, scene);
    try { gl.forceContextLoss(); } catch { /* already lost */ }
    try { gl.dispose(); } catch { /* noop */ }
  }, []);

  // Release the context when the viewer unmounts (navigating away).
  useEffect(() => () => releaseGl(), [releaseGl]);

  // Experimental pose system — opt-in via ?experimental=1 query param
  const [experimentalEnabled] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("experimental") === "1";
  });

  // Detect model type
  const modelType = detectModelType(modelPath);
  // TASK-3511: pose mode (drag joints, keyframes, saved animations), VRM only.
  const pose = usePoseMode(modelType === "vrm");

  // Arm-space offset — now universal for all model types
  const [armSpaceOffset, setArmSpaceOffset] = useState(0);

  // Trigger one-time fetch into the store
  useEffect(() => {
    void fetchModels();
    void fetchAnimations();
  }, [fetchModels, fetchAnimations]);

  // Recover from WebGL context loss when tab becomes visible again
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const gl = glRef.current;
      if (!gl) return;
      if (gl.getContext().isContextLost()) {
        console.log("[AvatarViewer] Tab visible + context lost — remounting canvas");
        setLoadError(null);
        setModelLoaded(false);
        releaseGl();
        setCanvasKey(k => k + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [releaseGl]);

  // TASK-3889: mark the load while it runs; see loadGuard.
  const drawing = settingsLoaded && !loadHeld && !waitingForSavedModel;
  const frameRate = useFrameRate();
  const avatarHidden = useAvatarHidden();
  // The canvas closes with it, and the renderer drops that context a moment
  // later; let go now so the drop isn't taken for a crash.
  useEffect(() => { if (!drawing) releaseGl(); }, [drawing, releaseGl]);
  useEffect(() => (drawing ? wantModel(modelPath) : undefined), [drawing, modelPath]);
  const endLoadRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!drawing || modelLoaded || loadError) return;
    endLoadRef.current?.(); // a load the user switched away from
    endLoadRef.current = beginLoad(modelPath);
  }, [drawing, modelLoaded, loadError, modelPath]);
  useEffect(() => {
    if (loadError) { endLoadRef.current?.(); return; }
    if (!modelLoaded) return;
    const settled = setTimeout(() => endLoadRef.current?.(), LOAD_SETTLE_MS);
    return () => clearTimeout(settled);
  }, [modelLoaded, loadError]);
  useEffect(() => () => endLoadRef.current?.(), []);

  // An install without voice never plays a reply, whatever voice the bot has.
  const voiceOffered = useVoiceListWanted();
  // The active bot's newest reply, for the subtitles, gestures and Stop.
  const { reply: activeReply, ownStream } = useNewestReply({
    botId: activeBot, userId: selectedUser ?? "", isAgentBot: isAgentBot(activeBotRecord),
    inCall: isInCall && callBot === activeBot, chatShown: paneOwnsVoice,
  });
  const isStreaming = activeReply?.status === "streaming";

  // One voice engine (TASK-3273): the composer mounts chat's ChatVoiceEngine,
  // which follows the Speak responses setting, volume, Stop, blocked-sound
  // recovery and call delivery replies. The page only reads its player for
  // lip sync, gestures and subtitles.
  const voicePlayer = useVoicePlaybackStore((s) => s.stream[activeBot]);
  const speakResponses = useChatVoicePrefs(activeBot).enabled;
  const voicePlayerRef = useRef(voicePlayer);
  useEffect(() => {
    voicePlayerRef.current = voicePlayer;
  }, [voicePlayer]);
  const voiceSpeaking = voicePlayer?.speaking ?? false;
  const voiceTurnActive = voicePlayer?.active ?? false;
  const stopVoice = useCallback(() => voicePlayerRef.current?.stop(), []);
  const getVoiceAnalyser = useCallback(() => voicePlayerRef.current?.getAnalyser() ?? null, []);
  const getSpokenText = useCallback(() => voicePlayerRef.current?.getSpokenText() ?? null, []);

  const [activeClipName, setActiveClipName] = useState<string | null>(null);
  // Who asked for the clip: the reply classifier's pick is a signal for the motion selector, a person's pick plays (TASK-3590).
  const [activeClipSource, setActiveClipSource] = useState<"classifier" | "user">("user");
  const audioAmplitudeRef = useRef(0);   // the voice's loudness this frame, for the mouth

  useEffect(() => {
    let rafId = 0;
    let frequencyData: Uint8Array<ArrayBuffer> | null = null;

    const tick = () => {
      // DURING A CALL: the realtime voice call drives the audio, and chat
      // streaming voice is suppressed (active = !isInCall). But its shared
      // app-shell output analyser PERSISTS (non-null, silent), so preferring it
      // would feed the mouth a flat signal → dead lip-sync. So while in a call
      // we read the CALL's analyser first (outputAnalyserRef). Outside a call,
      // prefer the streaming-voice analyser (chat/avatar-driven TTS).
      // A turn the call didn't start (another bot's delivery) is spoken by
      // streaming voice even mid-call (TASK-2964), so its mouth follows that.
      const deliverySpeaking = isInCall && voiceTurnActive;
      const analyserToUse = isInCall && !deliverySpeaking
        ? (outputAnalyserRef.current ?? getVoiceAnalyser())
        : (getVoiceAnalyser() ?? outputAnalyserRef.current);
      avatarAnalyserRef.current = analyserToUse;
      if (analyserToUse) {
        if (!frequencyData || frequencyData.length !== analyserToUse.frequencyBinCount) {
          frequencyData = new Uint8Array(analyserToUse.frequencyBinCount);
        }
        analyserToUse.getByteFrequencyData(frequencyData);

        let sum = 0;
        const start = Math.max(2, Math.floor(analyserToUse.frequencyBinCount * 0.02));
        const end = Math.min(analyserToUse.frequencyBinCount, Math.floor(analyserToUse.frequencyBinCount * 0.17));
        for (let index = start; index < end; index += 1) {
          sum += (frequencyData[index] / 255) ** 2;
        }
        const nextAmplitude = Math.sqrt(sum / Math.max(1, end - start));
        // A ref, not state: as state this re-rendered the whole viewer ~46 times
        // a second while the bot spoke (TASK-3904).
        audioAmplitudeRef.current = nextAmplitude;
      } else {
        audioAmplitudeRef.current = audioAmplitudeRef.current > 0.012 ? audioAmplitudeRef.current * 0.82 : 0;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [outputAnalyserRef, voiceTurnActive, getVoiceAnalyser, isInCall]);

  // Typing in the composer reads as "listening" for creatures (TASK-3153).
  const userTypedAtRef = useRef(-1e9);
  useEffect(() => {
    const el = composerBarRef.current;
    if (!el) return;
    const onInput = () => { userTypedAtRef.current = performance.now(); };
    el.addEventListener("input", onInput, true);
    return () => el.removeEventListener("input", onInput, true);
  }, []);

  // Track the Composer bar's height so the control panel can leave room for it.
  // Only while that's open: a reply's words, hidden then, change it as they wrap,
  // and must not re-render the page.
  useEffect(() => {
    const el = composerBarRef.current;
    if (!el) return;
    // The bot bar stops above the chat box, so it measures again too (TASK-4148).
    const measure = () => { if (panelOpen) setComposerBarHeight(el.offsetHeight); notifyBotRailBounds(); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => { ro.disconnect(); notifyBotRailBounds(); };
  }, [panelOpen]);

  useEffect(() => {
    const page = document.documentElement;
    const [root, toolbar, box] = [rootRef.current, toolbarRef.current, messageBoxRef.current];
    // The desktop window's bars only show on hover, except pose mode's.
    if (!root || !box) { setCovered(UNCOVERED); return; }
    const measure = () => {
      const h = root.clientHeight;
      if (!h) return;
      const area = root.getBoundingClientRect();
      const row = clipRow?.getBoundingClientRect();
      const middle = area.left + area.width / 2 - modelShift;
      // A bar that stops short of the model leaves her where she is.
      const under = row && row.left <= middle && row.right >= middle ? row.bottom - area.top : 0;
      // Studio over the sheet leaves her framed as without it.
      const sheet = sheetEl && !sheetCovered ? Math.max(0, area.bottom - sheetEl.getBoundingClientRect().top) : 0;
      const next = {
        ...coveredShare({
          height: h, toolbar: toolbar?.offsetHeight ?? DESKTOP_BAR_HEIGHT, clipBar: under, box: box.offsetHeight, sheet,
          typing: "softKeyboard" in page.dataset && !("typingShort" in page.dataset),
        }),
        navPx: toolbar ? parseFloat(getComputedStyle(toolbar).paddingTop) : DESKTOP_BAR_HEIGHT,
        boxPx: box.offsetHeight,
      };
      setCovered((was) => (Object.entries(next).every(([k, v]) => was[k as keyof typeof next] === v) ? was : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    // The toolbar moves down by its padding, which only the border box shows.
    for (const el of [root, toolbar, box, clipRow, sheetEl]) if (el) ro.observe(el, { box: "border-box" });
    // AppLayoutClient marks the page while a phone's keyboard is open.
    const mo = new MutationObserver(measure);
    mo.observe(page, { attributeFilter: ["data-soft-keyboard", "data-typing-short"] });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [pose.posing, clipRow, modelShift, sheetEl, sheetCovered, choosing]);

  // Stop button: cancel the in-flight turn if one is streaming, and silence
  // any voice audio already playing.
  const stopReply = useStopReply({
    selectedBot: activeBot, selectedUser: selectedUser ?? "", isAgentBot: isAgentBot(activeBotRecord), chatStream,
  });
  const stopAvatarAudio = useCallback(() => {
    if (isStreaming && activeBot) void stopReply();
    stopVoice();
  }, [isStreaming, activeBot, stopReply, stopVoice]);

  // Animation state — all model types share the universal clip list
  const configuredClips = useMemo<AnimationClipConfig[]>(
    () => storeAnimationClips,
    [storeAnimationClips],
  );

  // Consume animation queued by LLM response via event stream; another bot's
  // reply never moves this avatar. queueMicrotask
  // wraps the setState so react-hooks/set-state-in-effect doesn't fire.
  useEffect(() => {
    if (!pendingAnimation) return;
    queueMicrotask(() => {
      clearPendingAnimation();
      if (pendingAnimation.botId !== activeBot) return;
      setActiveClipSource("classifier");
      setActiveClipName(pendingAnimation.name);
    });
  }, [pendingAnimation, clearPendingAnimation, activeBot]);

  // A one-shot clip finished: back to the model's own motion.
  const handleClipComplete = useCallback(() => setActiveClipName(null), []);
  const [availableClips, setAvailableClips] = useState<string[]>(() =>
    configuredClips.map((c) => c.name)
  );
  // Mirror configuredClips into availableClips during render (the React
  // pattern for resetting state on prop change). Tracking the previous prop
  // reference avoids the cascading useEffect → setState the rule rejects.
  const [prevConfiguredClips, setPrevConfiguredClips] = useState(configuredClips);
  if (prevConfiguredClips !== configuredClips) {
    setPrevConfiguredClips(configuredClips);
    setAvailableClips(configuredClips.map((c) => c.name));
  }
  // With no clip files installed, list the gestures the model's own motion has
  // (TASK-3817). Saved pose animations (TASK-3511) join the list on VRM models.
  const activeMotion = useSyncExternalStore(subscribeActiveMotion, getActiveMotion, () => null);
  const clipChoices = useMemo(() => {
    const clips = availableClips.length ? availableClips : activeMotion?.motion.gestureNames() ?? [];
    const extra = pose.saved.map((a) => a.name).filter((n) => !clips.includes(n));
    return extra.length ? [...clips, ...extra] : clips;
  }, [availableClips, activeMotion, pose.saved]);
  const { setPosing } = pose;
  const togglePose = useCallback(() => {
    const on = !pose.posing;
    if (on) setActiveClipName(null);
    setPosing(on);
  }, [pose.posing, setPosing]);
  const leavePose = useCallback(() => setPosing(false), [setPosing]);
  const [clipBarOn, toggleClipBar] = useClipBar();
  // Desktop pose mode frames her and the stick figure together.
  const posedView = useMemo<Preset | null>(
    () => (pose.framing ? { ...activePreset, id: "pose-mode", ...pose.framing } : null),
    [activePreset, pose.framing],
  );
  const clearView = useMemo(() => framingView(activePreset, presets, covered), [activePreset, presets, covered]);
  const cameraPreset = posedView ?? clearView;

  // ─── Settings persistence ─────────────────────────────────────────────────
  // Switching models or unmounting still writes the last tweak.
  const settingsSaver = useMemo(() => createSettingsSaver((change) => saveSettings(modelPath, change)), [modelPath]);
  useEffect(() => () => void settingsSaver.flush(), [settingsSaver]);
  // Settings are one shared row per model, so only a user edit in this page
  // may write it. Loading, discovery defaults and normalisation change state
  // too; saving those would overwrite an edit another open page just made.
  const userEditedRef = useRef(false);

  // Model discovery and control state — declared before handleModelSwitch
  // so the setter references inside the callback aren't temporal-dead-zone
  // accesses (react-hooks/refs / "Cannot access variable before declared").
  const [modelDiscovery, setModelDiscovery] = useState<ModelDiscovery | null>(null);
  const [meshVisibility, setMeshVisibility] = useState<Record<string, boolean>>({});
  const [morphOverrides, setMorphOverrides] = useState<Record<string, number>>({});
  // Bones-tab preview: shown on the live avatar only, never saved.
  const [morphPreview, setMorphPreview] = useState<{ key: string; keys: string[] } | null>(null);
  const [defaultMeshVisibility, setDefaultMeshVisibility] = useState<Record<string, boolean>>({});
  const [materialOverrides, setMaterialOverrides] = useState<MaterialOverrides>(() => ({ ...DEFAULT_MATERIAL_OVERRIDES, modelControlsBase: "startup" })); // a look with no settings is fresh

  // Model settings presets
  const [modelPresets, setModelPresets] = useState<ModelSettingsPreset[]>([]);
  const [activeModelPresetId, setActiveModelPresetId] = useState<string | null>(null);
  const [presetModified, setPresetModified] = useState(false);
  // Style locks: per model, on this device, never part of a preset.
  const [styleLocks, setStyleLocks] = useState<Set<string>>(() => loadLocks(modelPath));
  const [styleLocksModel, setStyleLocksModel] = useState(modelPath);
  if (styleLocksModel !== modelPath) {
    setStyleLocksModel(modelPath);
    setStyleLocks(loadLocks(modelPath));
  }
  const handleToggleStyleLock = useCallback((key: string) => {
    setStyleLocks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      saveLocks(modelPath, next);
      return next;
    });
  }, [modelPath]);
  // Latest look, so preset loads and resets can keep locked settings.
  const lookRef = useRef<LookState | null>(null);
  useEffect(() => {
    lookRef.current = { meshVisibility, morphOverrides, materialOverrides };
  }, [meshVisibility, morphOverrides, materialOverrides]);
  // Latest model and selected preset, read when a preset POST resolves late.
  const presetSelectionRef = useRef({ modelPath, activePresetId: activeModelPresetId });
  useEffect(() => {
    presetSelectionRef.current = { modelPath, activePresetId: activeModelPresetId };
  }, [modelPath, activeModelPresetId]);

  // Scene settings
  const [sceneSettings, setSceneSettings] = useState<SceneSettings>(() => defaultSceneSettings(modelPath));
  const handleSceneSettingsChange = useCallback((patch: Partial<SceneSettings>) => {
    userEditedRef.current = true;
    setSceneSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // Model switching — reset all state when model changes
  const handleModelSwitch = useCallback((newPath: string) => {
    setFollowedModel(newPath);
    if (newPath === modelPath) return;
    userEditedRef.current = false;
    setModelLoaded(false);
    setLoadError(null);
    setModelDiscovery(null);
    setMeshVisibility({});
    setMorphOverrides({});
    setMorphPreview(null);
    setDefaultMeshVisibility({});
    setMaterialOverrides({ ...DEFAULT_MATERIAL_OVERRIDES, modelControlsBase: "startup" });
    setActiveClipName(null);
    setModelPresets([]);
    setActiveModelPresetId(null);
    setArmSpaceOffset(0);
    setSceneSettings(defaultSceneSettings(newPath));
    setPresets(FALLBACK_PRESETS);
    setActivePreset(FALLBACK_PRESETS[0]);
    camVecRef.current = null;
    clearCamera();
    setSettingsLoaded(false);
    setAvailableClips(storeAnimationClips.map((c) => c.name));
    setModelPath(newPath);
    // A canvas that ran out of graphics memory can't draw the next model either.
    contextLossRetries.current = 0;
    if (glRef.current?.getContext().isContextLost()) {
      releaseGl();
      setCanvasKey(k => k + 1);
    }
  }, [modelPath, storeAnimationClips, releaseGl]);
  /** Someone picked an avatar in this view. */
  const { choose: chooseAvatar, forget: forgetAvatar } = botAvatar;
  const handleModelPick = useCallback((newPath: string) => {
    setHeldModel(null);
    chooseAvatar(newPath);
    handleModelSwitch(newPath);
  }, [chooseAvatar, handleModelSwitch]);


  // Another bot's avatar, or one picked on another device or tab.
  useEffect(() => {
    if (modelToFollow) queueMicrotask(() => handleModelSwitch(modelToFollow));
  }, [modelToFollow, handleModelSwitch]);

  const handleModelDeleted = useCallback((deletedPath: string) => {
    if (deletedPath !== modelPath) return;
    // Don't resurrect settings for the model that was just deleted.
    settingsSaver.drop();
    const next = forgetAvatar(deletedPath);
    if (next) handleModelSwitch(next);
  }, [forgetAvatar, handleModelSwitch, modelPath, settingsSaver]);

  const toggleStudio = useCallback(() => setPanelOpen((open) => !open), []);
  // A conversation Studio covers isn't on screen, so its button shows it.
  const toggleConversation = useCallback(() => {
    if (conversationOpen && !sheetCovered) setConversationOpen(false);
    else openConversation();
  }, [conversationOpen, sheetCovered, openConversation]);
  // Ctrl/Cmd+Shift+D opens Studio on its Debug tab (the readout lives there).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "d") {
        event.preventDefault();
        writeDevicePreference(DEVICE_PREF_KEYS.avatarPanelTab, "bones");
        emitAppEvent("bawthub:avatar-studio-debug");
        setPanelOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Snap — capture current canvas composited over a dark background, save to disk
  const handleSnap = useCallback(async (): Promise<string | null> => {
    const renderer = glRef.current;
    if (!renderer || !settingsLoaded) return null;
    try {
      const src = renderer.domElement;
      const dpr = window.devicePixelRatio || 1;

      // Studio floats over the canvas without covering a side, so no crop.
      void dpr;
      const cropLeft = 0;
      const srcWidth = src.width;

      const offscreen = document.createElement("canvas");
      offscreen.width = srcWidth;
      offscreen.height = src.height;
      const ctx = offscreen.getContext("2d");
      if (!ctx) return null;
      // Recreate .app-page-background: linear-gradient(135deg) + radial blue overlay
      const W = srcWidth, H = src.height;
      const half = (W + H) / 4;
      const linGrad = ctx.createLinearGradient(W / 2 - half, H / 2 - half, W / 2 + half, H / 2 + half);
      linGrad.addColorStop(0, "#020617");
      linGrad.addColorStop(0.45, "#0b1736");
      linGrad.addColorStop(1, "#020617");
      ctx.fillStyle = linGrad;
      ctx.fillRect(0, 0, W, H);
      const rg = ctx.createRadialGradient(W * 0.5, H * 0.18, 0, W * 0.5, H * 0.18, W * 0.36);
      rg.addColorStop(0, "rgba(37,99,235,0.22)");
      rg.addColorStop(0.7, "rgba(37,99,235,0)");
      rg.addColorStop(1, "rgba(37,99,235,0)");
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(src, cropLeft, 0, srcWidth, src.height, 0, 0, srcWidth, src.height);
      const dataUrl = offscreen.toDataURL("image/jpeg", 0.92);
      const r = await fetch("/api/avatar/model-photos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelPath, dataUrl }),
      });
      if (!r.ok) return null;
      const { photoUrl } = await r.json() as { photoUrl: string };
      bumpPhotoVersion(modelPath);

      // Save a pending edit now, so the photo and the restored view match.
      void settingsSaver.flush();

      return photoUrl;
    } catch { return null; }
  }, [bumpPhotoVersion, modelPath, settingsLoaded, settingsSaver]);

  // Frame guide overlay
  const [showFrame, setShowFrame] = useState(false);
  const frameLeft = 0;

  // Bone mapping and morph target overrides from DB
  const [boneMappingOverride, setBoneMappingOverride] = useState<Map<string, string> | null>(null);
  // Use state (not a ref) for the morph target override so we can read its
  // current value in JSX without violating react-hooks/refs.
  const [morphTargetOverride, setMorphTargetOverride] = useState<
    { mouthOpen?: string; blink?: string } | null
  >(null);
  const boneTestRef = useRef<{ boneName: string; active: boolean } | null>(null);
  const handleBoneTest = useCallback((boneName: string, active: boolean) => {
    boneTestRef.current = active ? { boneName, active } : null;
  }, []);
  const [bonesTabActive, setBonesTabActive] = useState(false);
  // TASK-4985: a move the bot plays itself, now, rather than the pick after its reply.
  const handleClipStarted = useBotMoves({
    bot: activeBot, isVrm: modelType === "vrm", saved: pose.savedNames,
    clips: useMemo(() => configuredClips.map((c) => c.name), [configuredClips]),
    busy: pose.posing || bonesTabActive, playing: activeClipName,
    play: (name) => { setActiveClipSource("user"); setActiveClipName(name); },
  });
  // What the conversation is doing, for creatures that act it out (TASK-3153).
  // In a call the reply arrives word by word as it's spoken; its first words
  // name the reply until the call clears it.
  const callReplyText = isInCall && callBot === activeBot ? callBotReply : "";
  // TASK-3574: a manga mark over the head while the bot thinks or runs tools.
  const emoteStreamRef = useRef(ownStream);
  useEffect(() => { emoteStreamRef.current = ownStream; });
  const botWorking = useStreamingBotIds().has(activeBot ?? "");
  const emoteBusyRef = useRef(botWorking);
  useEffect(() => { emoteBusyRef.current = botWorking; });
  const emoteSpeakingRef = useRef(false);
  // Voice being on for a turn is not speech: only once audio has started in
  // this voice turn do marks stay off (its pauses included) until it ends.
  const emoteSpokeRef = useRef(false);
  useEffect(() => {
    if (!voiceTurnActive) emoteSpokeRef.current = false;
    else if (voiceSpeaking) emoteSpokeRef.current = true;
    emoteSpeakingRef.current = voiceSpeaking || emoteSpokeRef.current;
  });
  const emoteElRef = useRef<HTMLDivElement>(null);
  const switched = useSwitchTurn(activeBotRecord?.slug ?? null, modelLoaded);
  const [emoteKind, setEmoteKind] = useState<EmoteKind | null>(null);
  const creatureConversation = useMemo<CreatureConversation>(() => {
    if (callReplyText) {
      return {
        replyKey: `call:${callReplyText.split(/\s+/).slice(0, 4).join(" ")}`,
        replyText: () => callReplyText,
        replyFinal: false,
        botBusy: false,
        userTypedAtRef,
        paused: bonesTabActive,
      };
    }
    return {
      replyKey: activeReply?.userMessageId ?? null,
      replyText: () => replyTextNow(activeReply),
      replyFinal: !!activeReply && activeReply.status !== "streaming",
      botBusy: isStreaming && !voiceSpeaking,
      userTypedAtRef,
      paused: bonesTabActive,
    };
  }, [callReplyText, activeReply, isStreaming, voiceSpeaking, bonesTabActive]);

  // Load settings and presets from DB when model changes. The settings-loaded
  // flag now lives in state (settingsLoaded) instead of a ref so the
  // react-hooks/refs rule doesn't fire on cross-effect mutations.
  useEffect(() => {
    let cancelled = false;
    // Defer the synchronous state writes into a microtask callback so
    // react-hooks/set-state-in-effect doesn't fire.
    queueMicrotask(() => {
      setSettingsLoaded(false);
      setBoneMappingOverride(null);
      setSceneSettings(defaultSceneSettings(modelPath));
    });
    queueMicrotask(() => setMorphTargetOverride(null));
    (async () => {
      if (modelPath.startsWith("blob:")) {
        queueMicrotask(() => { if (!cancelled) setSettingsLoaded(true); });
        return;
      }
      let settings, modelPresetsList, boneMappingRes;
      try {
        [settings, modelPresetsList, boneMappingRes] = await Promise.all([
          fetchSettings(modelPath),
          fetchPresets(modelPath),
          fetchBoneMapping(modelPath),
        ]);
      } catch (err) {
        if (cancelled) return;
        // Settings stay "not loaded", so nothing is drawn or saved until Try again works.
        console.error("Couldn't load the avatar's saved settings:", err);
        setLoadError("Couldn't load this avatar's saved settings. Nothing has been changed.");
        return;
      }
      if (cancelled) return;
      if (boneMappingRes?.mapping && typeof boneMappingRes.mapping === "object" && Object.keys(boneMappingRes.mapping).length > 0) {
        setBoneMappingOverride(new Map(Object.entries(boneMappingRes.mapping)));
      }
      if (boneMappingRes?.morphTargets && typeof boneMappingRes.morphTargets === "object") {
        setMorphTargetOverride(boneMappingRes.morphTargets);
      }
      if (cancelled) return;
      if (settings) {
        setMeshVisibility(prev => ({ ...prev, ...settings.meshVisibility }));
        const rawOverrides = settings.morphOverrides ?? {};
        setMorphOverrides(rawOverrides);
        const m = settings.materialOverrides;
        const base = m && typeof m === "object" && "materialVisibility" in m ? m as MaterialOverrides : DEFAULT_MATERIAL_OVERRIDES;
        setMaterialOverrides(withControlsBase(
          { ...base, materialVisibility: base.materialVisibility ?? {} }, settings.meshVisibility, rawOverrides,
        ));
        setActiveModelPresetId(settings.activePresetId ?? null);
        setArmSpaceOffset(settings.armSpaceOffset ?? 0);
        if (settings.sceneSettings && typeof settings.sceneSettings === "object") {
          setSceneSettings(prev => ({ ...prev, ...settings.sceneSettings }));
        }
      }
      setModelPresets(modelPresetsList);
      // Edits made before the load landed were replaced by the saved state.
      userEditedRef.current = false;
      setSettingsLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [modelPath, settingsTry]);

  // Save a user edit once the model is up; anything else is what's already saved.
  useEffect(() => {
    const edited = userEditedRef.current;
    if (choosing || localFile || !settingsLoaded || (edited && !modelDiscovery)) return;
    userEditedRef.current = false;
    settingsSaver.changed({
      meshVisibility, morphOverrides, materialOverrides, armSpaceOffset, sceneSettings,
      activePresetId: persistablePresetId(activeModelPresetId),
    }, edited);
  }, [choosing, localFile, settingsSaver, meshVisibility, morphOverrides, materialOverrides, activeModelPresetId, armSpaceOffset, sceneSettings, modelDiscovery, settingsLoaded]);

  // Ref keeps handleModelDiscovered stable so useModelSetup's effect doesn't
  // re-run when the animation list arrives from the API. The mutation lives
  // in a useEffect (not during render) to satisfy react-hooks/refs.
  const configuredClipsRef = useRef(configuredClips);
  useEffect(() => {
    configuredClipsRef.current = configuredClips;
  }, [configuredClips]);

  // The autoPresets array last snapped to. A model re-reports discovery when
  // its menu controls change, carrying the same autoPresets array; that must
  // not yank the camera back to the default view (TASK-3450).
  const snappedAutoPresetsRef = useRef<ModelDiscovery["autoPresets"] | null>(null);
  const viewKey = viewKeyFor(modelPath);
  const handleModelDiscovered = useCallback((info: ModelDiscovery) => {
    setModelDiscovery(info);
    // Apply auto-computed presets and snap the camera to where it was left.
    if (info.autoPresets.length > 0 && info.autoPresets !== snappedAutoPresetsRef.current) {
      snappedAutoPresetsRef.current = info.autoPresets;
      setPresets(info.autoPresets);
      // Merge in any saved overrides so the starting view honors a saved
      // "Upper Body" angle instead of the auto-computed one.
      setActivePreset(startingView(viewKey, mergeCameraPresets(info.autoPresets, cameraPresetsRef.current)));
      setCameraSnapKey(k => k + 1);
    }
    setModelLoaded(true);
    const defaults: Record<string, boolean> = {};
    for (const m of info.meshes) defaults[m.name] = true;
    setDefaultMeshVisibility(defaults);
    // Keep the same object when nothing is new: a fresh meshVisibility makes
    // the model recompute its menu values and report discovery again, which
    // landed back here — a render loop that ended in React #185 (TASK-3450).
    setMeshVisibility(prev => (Object.keys(defaults).every((k) => k in prev) ? prev : { ...defaults, ...prev }));
    const embedded = info.embeddedAnimations.filter(
      (n) => !configuredClipsRef.current.some((c) => c.name === n)
    );
    if (embedded.length > 0) {
      setAvailableClips(prev => [...new Set([...prev, ...embedded])]);
    }
  }, [viewKey]);

  const handleMeshToggle = useCallback((name: string, visible: boolean) => {
    setMeshVisibility(prev => ({ ...prev, [name]: visible }));
    userEditedRef.current = true;
    setPresetModified(true);
  }, []);

  const handleMorphChange = useCallback((key: string, value: number) => {
    setMorphOverrides(prev => {
      const next = { ...prev };
      for (const k of morphKeysFor(key, modelDiscovery)) {
        // Zero releases animated shapes, but is a real edit on a nonzero base.
        const base = modelDiscovery?.morphTargets.find(mt => `${mt.meshName}::${mt.name}` === k)?.defaultValue;
        if (value === 0 && !base) delete next[k];
        else next[k] = value;
      }
      return next;
    });
    userEditedRef.current = true;
    setPresetModified(true);
  }, [modelDiscovery]);

  const handleMorphPreview = useCallback((key: string, active: boolean) => {
    if (active) setMorphPreview({ key, keys: morphKeysFor(key, modelDiscovery) });
    else setMorphPreview(prev => (prev?.key === key ? null : prev));
  }, [modelDiscovery]);

  const renderedMorphOverrides = useMemo(
    () => {
      // Settings may arrive before discovery. Suppress legacy zero entries on
      // animated zero-base shapes only once we know the authored weights.
      const active = Object.fromEntries(Object.entries(morphOverrides).filter(([key, v]) =>
        v > 0 || (v === 0 && modelDiscovery?.morphTargets.some(mt => mt.defaultValue && `${mt.meshName}::${mt.name}` === key)),
      ));
      return withMorphPreview(active, morphPreview?.keys ?? null);
    },
    [morphOverrides, morphPreview, modelDiscovery],
  );

  const handleResetMorphs = useCallback(() => {
    const cur = lookRef.current;
    setMorphOverrides(cur ? keepLocked({ ...cur, morphOverrides: {} }, cur, styleLocks).morphOverrides : {});
    userEditedRef.current = true;
    setPresetModified(true);
  }, [styleLocks]);

  const handleArmSpaceChange = useCallback((value: number) => {
    userEditedRef.current = true;
    setArmSpaceOffset(value);
  }, []);

  const handleResetMeshes = useCallback(() => {
    userEditedRef.current = true;
    const cur = lookRef.current;
    setMeshVisibility(cur ? keepLocked({ ...cur, meshVisibility: defaultMeshVisibility }, cur, styleLocks).meshVisibility : defaultMeshVisibility);
  }, [defaultMeshVisibility, styleLocks]);

  const handleMaterialChange = useCallback((partial: Partial<MaterialOverrides>) => {
    setMaterialOverrides(prev => ({ ...prev, ...partial }));
    userEditedRef.current = true;
    setPresetModified(true);
  }, []);

  const handleResetMaterials = useCallback(() => {
    // The look keeps what its menu builds on.
    setMaterialOverrides((prev) => {
      const reset: MaterialOverrides = { ...DEFAULT_MATERIAL_OVERRIDES, ...(prev.modelControlsBase ? { modelControlsBase: prev.modelControlsBase } : {}) };
      const cur = lookRef.current;
      return cur ? keepLocked({ ...cur, materialOverrides: reset }, { ...cur, materialOverrides: prev }, styleLocks).materialOverrides : reset;
    });
    userEditedRef.current = true;
    setPresetModified(true);
  }, [styleLocks]);

  // ── Preset handlers ──
  const handleLoadPreset = useCallback((preset: ModelSettingsPreset) => {
    userEditedRef.current = true;
    settingsSaver.presetPicked();
    const presetMats = preset.materialOverrides;
    const target: LookState = {
      meshVisibility: { ...defaultMeshVisibility, ...preset.meshVisibility },
      morphOverrides: preset.morphOverrides ?? {},
      materialOverrides: withControlsBase(
        presetMats && "materialVisibility" in presetMats ? presetMats as MaterialOverrides : DEFAULT_MATERIAL_OVERRIDES,
        preset.meshVisibility, preset.morphOverrides,
      ),
    };
    // Locked settings keep their current value; the rest follow the preset.
    const cur = lookRef.current;
    const applied = cur ? keepLocked(target, cur, styleLocks) : target;
    setMeshVisibility(applied.meshVisibility);
    setMorphOverrides(applied.morphOverrides);
    setMaterialOverrides(applied.materialOverrides);
    setActiveModelPresetId(preset.id);
    setPresetModified(cur ? lockedDiffers(cur, target, styleLocks) : false);
  }, [defaultMeshVisibility, settingsSaver, styleLocks]);

  // TASK-3460: a bot put a saved preset on this avatar; apply it like a pick
  // here, so locked settings stay and the usual autosave stores the result.
  useEffect(() => {
    if (!settingsLoaded) return;
    return onAppEvent("app:avatar-preset-changed", (detail) => {
      const change = parseAvatarPresetChanged(detail);
      if (!change || change.modelPath !== modelPath) return;
      handleLoadPreset(change.preset as unknown as ModelSettingsPreset);
    });
  }, [settingsLoaded, modelPath, handleLoadPreset]);

  const handleSavePreset =useCallback((id: string) => {
    setModelPresets(prev => {
      const next = prev.map(p => p.id === id ? { ...p, meshVisibility, morphOverrides, materialOverrides } : p);
      updatePresetApi(id, { meshVisibility, morphOverrides, materialOverrides });
      return next;
    });
    setPresetModified(false);
  }, [meshVisibility, morphOverrides, materialOverrides]);

  const handleSaveNewPreset = useCallback((name: string) => {
    const tempId = `${TEMP_PRESET_PREFIX}${Date.now()}`;
    const preset: ModelSettingsPreset = { id: tempId, name, meshVisibility, morphOverrides, materialOverrides };
    userEditedRef.current = true;
    setModelPresets(prev => [...prev, preset]);
    setActiveModelPresetId(tempId);
    setPresetModified(false);
    createPresetApi(modelPath, { name, meshVisibility, morphOverrides, materialOverrides }).then(created => {
      if (!created) {
        // Refused: it was never saved, so it leaves the list again.
        if (shouldAdoptCreatedPreset(presetSelectionRef.current, { modelPath, tempId })) setActiveModelPresetId(null);
        setModelPresets(prev => prev.filter(p => p.id !== tempId));
        return;
      }
      // Only a preset still on this model's list gets its server id.
      if (presetSelectionRef.current.modelPath === modelPath) {
        setModelPresets(prev => prev.map(p => p.id === tempId ? { ...p, id: created.id } : p));
      }
      // The POST can land after the 400 ms save already stored temp_*.
      // Re-arm the save so the real id persists, but only if the user is
      // still on this model with the new preset selected.
      if (shouldAdoptCreatedPreset(presetSelectionRef.current, { modelPath, tempId })) {
        userEditedRef.current = true;
        setActiveModelPresetId(created.id);
      }
    });
  }, [meshVisibility, morphOverrides, materialOverrides, modelPath]);

  const handleDeletePreset = useCallback((id: string) => {
    const at = modelPresets.findIndex(p => p.id === id);
    setModelPresets(prev => prev.filter(p => p.id !== id));
    if (activeModelPresetId === id) {
      userEditedRef.current = true;
      setActiveModelPresetId(null);
    }
    void deletePresetApi(id).then((deleted) => {
      if (deleted || at < 0 || presetSelectionRef.current.modelPath !== modelPath) return;
      setModelPresets(prev => [...prev.slice(0, at), modelPresets[at], ...prev.slice(at)]);
    });
  }, [activeModelPresetId, modelPresets, modelPath]);

  const handleRenamePreset = useCallback((id: string, name: string, description: string) => {
    setModelPresets(prev => prev.map(p => p.id === id ? { ...p, name, description: description || null } : p));
    const before = modelPresets.find(p => p.id === id);
    void updatePresetApi(id, { name, description }).then((saved) => {
      if (saved || !before) return;
      setModelPresets(prev => prev.map(p => p.id === id ? { ...p, name: before.name, description: before.description } : p));
    });
  }, [modelPresets]);

  // ── Custom camera angles ──
  // Snapshot the live orbit state (camVecRef, kept fresh by CameraRig.onMove)
  // as a named quick-select angle. Stored in sceneSettings.cameraPresets so it
  // persists through the existing debounced settings save — no new endpoint.
  const cameraPresets = sceneSettings.cameraPresets ?? EMPTY_CAMERA_PRESETS;
  // Effective quick-select list: procedural presets with same-named saved
  // angles overriding them, plus any novel saved angles appended.
  const effectivePresets = useMemo(
    () => mergeCameraPresets(presets, cameraPresets),
    [presets, cameraPresets],
  );
  useEffect(() => { cameraPresetsRef.current = cameraPresets; }, [cameraPresets]);

  /** The user chose a camera angle. A new object, so picking the same one again returns to it. */
  const pickCamera = useCallback((preset: Preset) => {
    rememberView(viewKey, preset);
    setActivePreset({ ...preset });
  }, [viewKey]);
  /** The user zoomed, panned or turned the camera to a view of their own. */
  const handleOwnView = useCallback((pos: Preset["pos"], tgt: Preset["tgt"]) => {
    const view = ownView(pos, tgt);
    rememberView(viewKey, view);
    setActivePreset(view);
  }, [viewKey]);
  const viewSaved = useMemo(() => startsAtSavedView(viewKey, cameraPresets), [viewKey, cameraPresets]);

  const handleSaveCameraPreset = useCallback((name: string) => {
    // Typing the name opens a phone's keyboard, which moves Upper: save its usual framing.
    const cur = activePreset.head && !pose.framing ? activePreset : camVecRef.current;
    if (!cur) return;
    const preset: Preset = {
      id: `cam-${randomUuid()}`,
      name: name.trim(),
      pos: cur.pos,
      tgt: cur.tgt,
    };
    // Re-saving an existing name updates that angle in place instead of stacking
    // a duplicate row in Saved Angles (case-insensitive, matches the merge rule).
    const key = preset.name.trim().toLowerCase();
    userEditedRef.current = true;
    setSceneSettings(prev => ({
      ...prev,
      cameraPresets: [
        ...(prev.cameraPresets ?? []).filter(p => p.name.trim().toLowerCase() !== key),
        preset,
      ],
    }));
    pickCamera(preset);
  }, [activePreset, pose.framing, pickCamera]);

  const handleDeleteCameraPreset = useCallback((id: string) => {
    userEditedRef.current = true;
    setSceneSettings(prev => ({
      ...prev,
      cameraPresets: (prev.cameraPresets ?? []).filter(p => p.id !== id),
    }));
  }, []);

  // Out of the way of Settings, the chat sheet and pose mode's bar.
  const pinNotice = activeBot && !panelOpen && !sheetOpen && !pose.posing ? (
    <AvatarPinNotice listOpen={choosing} avatar={botAvatar} botSlug={activeBot} botName={activeBotRecord?.name ?? activeBot} bots={voiceBots}
      nameOf={(path) => availableModels.find((m) => m.path === path)?.name ?? path.split("/").pop() ?? path} />
  ) : null;

  return (
    // TASK-3650: overflow-clip so the closed Studio sheet (translated below
    // the page, invisible) doesn't stretch the page's scroll area and show a
    // scrollbar over the avatar. clip, not hidden: it can't become a scroller.
    <div
      ref={rootRef}
      data-avatar-root=""
      className="relative w-full h-full overflow-clip"
      style={{ ["--avatar-composer-h" as string]: `${composerBarHeight}px` }}
    >
      {!firstLook && <FullScreenLoader
        modelLoaded={modelLoaded}
        modelDrawn={modelLoaded && modelDrawn}
        error={loadHeld
          ? `The page closed last time while ${modelDisplayName} was loading. This device may not have enough free memory for it.`
          : loadError}
        otherModels={availableModels.filter((m) => m.path !== modelPath)}
        onPickModel={handleModelPick}
        onRetry={() => {
          setHeldModel(null);
          setLoadError(null);
          contextLossRetries.current = 0;
          if (glRef.current?.getContext().isContextLost()) {
            releaseGl();
            setCanvasKey(k => k + 1);
          }
          clearAvatarModelCache(modelPath);
          void fetchModels(true);
          if (!settingsLoaded) setSettingsTry(k => k + 1);
          setRetryKey(k => k + 1);
        }}
      />}

      {drawing && (
        <Canvas
          key={canvasKey}
          data-avatar-canvas=""
          className={choosing ? "pointer-coarse:origin-[50%_15%] pointer-coarse:scale-[0.56]" : undefined}
          camera={{ position: activePreset.pos, fov: 44, near: 0.01, far: 100 }}
          shadows={{ type: THREE.PCFShadowMap }}
          gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: "high-performance", toneMapping: TONE_CURVES[sceneSettings.toneMapping] }}
          // TASK-3645: with Studio beside the model, centre her in what's left.
          style={{ background: "transparent", transform: modelShift ? `translateX(-${modelShift}px)` : undefined, transition: "transform 200ms ease-out" }}
          frameloop={isAutomatedBrowser() || avatarHidden || frameRate !== "full" ? "demand" : "always"}
          onCreated={({ gl, scene }) => {
            glRef.current = gl;
            sceneRef.current = scene;
            dropUploadedShapeKeys(gl);
            canvasListeners.current?.abort();
            const listeners = canvasListeners.current = new AbortController();
            // TASK-3300: tell the desktop app where the model is drawn.
            desktopReporterStop.current?.();
            desktopReporterStop.current = startDesktopShellReporter(gl.domElement);
            // Clear the retry counter ONLY after the context has proven stable
            // for a while. Resetting it unconditionally here let every recovery
            // remount reset the guard, so "give up after 2" never fired and a
            // single context loss became an infinite remount/flash loop.
            const stableTimer = setTimeout(() => { if (glRef.current === gl) contextLossRetries.current = 0; }, 10000);
            gl.domElement.addEventListener("webglcontextlost", (e) => {
              e.preventDefault();
              // A canvas we already released: its event would self-trigger.
              if (glRef.current !== gl) return;
              clearTimeout(stableTimer);
              setModelLoaded(false);
              if (contextLossRetries.current < 2) {
                contextLossRetries.current++;
                // Back off progressively so we don't hammer a dying GPU.
                const delay = contextLossRetries.current * 1500;
                console.warn(`[AvatarViewer] WebGL context lost — auto-retry ${contextLossRetries.current}/2 in ${delay}ms`);
                setTimeout(() => {
                  if (glRef.current !== gl) return; // replaced meanwhile
                  releaseGl();
                  setCanvasKey(k => k + 1);
                }, delay);
              } else {
                console.warn("[AvatarViewer] WebGL context lost — retries exhausted, stopping remounts to avoid a flash loop (recovers on tab re-focus)");
                setLoadError("The 3D view keeps stopping on this device. It may be out of graphics memory.");
              }
            }, { capture: true, signal: listeners.signal });
            gl.domElement.addEventListener("webglcontextrestored", () => {
              if (glRef.current !== gl) return;
              console.log("[AvatarViewer] WebGL context restored — remounting canvas");
              setLoadError(null);
              setModelLoaded(false);
              releaseGl();
              setCanvasKey(k => k + 1);
            }, { capture: true, signal: listeners.signal });
          }}
        >
          {isAutomatedBrowser() ? <AutomationFrameTicker /> : !avatarHidden && frameRate !== "full" && <FrameRateTicker fps={Number(frameRate)} />}
          <RendererCleanup />
          <DrawTimer />
          <SceneLighting settings={sceneSettings} />

          <group ref={modelGroupRef} visible={false}>
          <ModelErrorBoundary
            key={`${modelPath}#${retryKey}`}
            fallback={null}
            onError={() => {
              // Stay on the avatar that was picked, so Try again means that one.
              setLoadError(
                availableModels.length === 0
                  ? `No avatar models are installed. Add a model file (${modelPath.split("/").pop() || modelPath}) to this install's avatar assets.`
                  : `${modelDisplayName} couldn't be loaded.`,
              );
            }}
          >
            <Suspense fallback={null}>
              <AvatarModel
                modelPath={modelPath}
                isSpeaking={voiceSpeaking}
                audioAmplitudeRef={audioAmplitudeRef}
                analyserRef={avatarAnalyserRef}
                meshVisibility={meshVisibility}
                morphOverrides={renderedMorphOverrides}
                materialOverrides={materialOverrides}
                onModelDiscovered={handleModelDiscovered}
                animationClips={configuredClips}
                activeClipName={bonesTabActive ? null : activeClipName}
                activeClipSource={activeClipSource}
                onClipComplete={handleClipComplete}
                onClipStarted={handleClipStarted}
                armSpaceOffset={armSpaceOffset}
                boneMappingOverride={boneMappingOverride}
                morphTargetOverride={morphTargetOverride}
                conversation={creatureConversation}
                poseDriver={pose.driver}
                viewSaved={viewSaved}
              />
            </Suspense>
          </ModelErrorBoundary>
          </group>
          {pose.posing && (
            <PoseLayer
              driver={pose.driver}
              selected={pose.selected}
              onSelect={pose.setSelected}
              view={pose.view}
              showJoints={pose.showJoints}
              onFraming={pose.setFraming}
              body={presets.find((p) => p.body)?.body}
              covered={covered}
              coveredPx={modelShift * 2}
            />
          )}

          <BoneTestEffect boneTestRef={boneTestRef} />
          {modelLoaded && <EmoteAnchor bot={activeBot} busyRef={emoteBusyRef} speakingRef={emoteSpeakingRef} streamRef={emoteStreamRef} elRef={emoteElRef} onKind={setEmoteKind} />}
          {switched.turn > 0 && modelLoaded && modelDrawn && (
            <SwitchPlacard
              bot={activeBotRecord}
              turn={switched.turn}
              onDone={switched.done}
              toolbar={toolbarRef}
              coveredTop={DESKTOP_AVATAR ? DESKTOP_BAR_HEIGHT : covered.navPx}
              panel={modelShift * 2}
            />
          )}
          {experimentalEnabled && modelLoaded && (
            <Suspense fallback={null}>
              <LazySceneExposer />
            </Suspense>
          )}
          {modelLoaded && <FirstDraw model={modelGroupRef} onDrawn={setModelDrawn} />}
          {modelLoaded && (
            <CameraRig preset={cameraPreset} onPlaced={handleCameraPlaced} onUserView={pose.framing ? undefined : handleOwnView} snap={cameraSnapKey > 0 ? cameraSnapKey : undefined} onMove={(p, t) => {
              camVecRef.current = { pos: [p.x, p.y, p.z], tgt: [t.x, t.y, t.z] };
              showCamera(p, t);
            }} />
          )}
        </Canvas>
      )}
      {settingsLoaded && <AvatarEmoteMark elRef={emoteElRef} kind={emoteKind} />}

      {/* TASK-3300: the desktop window is just the model; the chat's voice
          engine (no UI) speaks the bot's replies and drives the lip-sync. */}
      {DESKTOP_AVATAR ? (<>
        <DesktopAvatarChrome
          botName={activeBotRecord?.name ?? activeBot ?? "Avatar"}
          activeBot={activeBot}
          bots={voiceBots}
          presets={modelPresets}
          activePresetId={activeModelPresetId}
          onPreset={handleLoadPreset}
          models={availableModels}
          modelPath={modelPath}
          onModel={handleModelPick}
          avatar={botAvatar}
          settingsOpen={panelOpen}
          onToggleSettings={toggleStudio}
          chatOpen={chatOpen && !sheetCovered}
          onToggleChat={toggleConversation}
          posing={pose.posing}
          onTogglePose={modelType === "vrm" && modelLoaded ? togglePose : undefined}
          clipBarOn={clipBarOn}
          onToggleClipBar={toggleClipBar}
          framings={pose.posing ? [] : FRAMINGS.map((f) => {
            const preset = findFraming(effectivePresets, f);
            return { label: f.label, on: !!preset && preset.id === activePreset.id, select: preset ? () => pickCamera(preset) : undefined };
          })}
          app={desktopUpdate.status ? { ...desktopUpdate.status, onAuto: desktopUpdate.setAuto, onCheck: desktopUpdate.busy ? undefined : () => void desktopUpdate.checkNow() } : undefined}
        />
        {/* The chat bar (mic, call, voice) shows with the hover frame; it
            stays mounted so its voice engine keeps speaking replies. */}
        <style>{"[data-desktop-composer]{opacity:0;pointer-events:none;transition:opacity .15s}html[data-desktop-hover] [data-desktop-composer],[data-desktop-composer][data-in-call]{opacity:1;pointer-events:auto}"}</style>
        <DesktopLiveWords />
        {clipBarOn && !pose.posing && <ClipReview botSlug={activeBot} top={40} position="fixed" onEdit={pose.editClip} />}
        {/* TASK-3640: pose mode's bar takes the chat bar's place, as in the browser. */}
        {pose.posing && (
          <div ref={messageBoxRef} style={{ position: "fixed", left: 0, right: 1, bottom: 1, zIndex: 51 }}>
            <PoseBar
              driver={pose.driver}
              selected={pose.selected}
              view={pose.view}
              onView={pose.setView}
              showJoints={pose.showJoints}
              onShowJoints={pose.setShowJoints}
              narrow={pose.narrow}
              saved={pose.saved}
              onExit={leavePose}
            />
          </div>
        )}
        <div style={{ position: "fixed", left: 0, right: 1, bottom: 1, zIndex: 50, pointerEvents: "none" }}>
          <DesktopSwitchNotice bots={voiceBots} />
          {pinNotice}
          {desktopUpdate.status && desktopUpdate.notice ? (
            <DesktopUpdateNotice
              notice={desktopUpdate.notice}
              installed={desktopUpdate.status.version}
              onInstall={desktopUpdate.install}
              onDismiss={desktopUpdate.dismiss}
            />
          ) : null}
          {activeBot ? (
            <div data-desktop-composer="" data-in-call={inCall ? "" : undefined} style={{ visibility: pose.posing ? "hidden" : undefined }}>
              <StandaloneComposer
                selectedBot={activeBot}
                selectedUser={selectedUser}
                showCallControls
                showBotPicker={false}
                fullWidth
              />
            </div>
          ) : null}
        </div>
      </>) : (<>
      {/* Pose mode stops her idle clips, so their review bar has nothing to act on. */}
      {!choosing && clipBarOn && !pose.posing && <ClipReview botSlug={activeBot} boxHeight={covered.boxPx} onEdit={pose.editClip} onFixedRow={setClipRow} />}
      {/* Frame guide overlay — shows portrait crop zone for snapping */}
      {showFrame && (
        <div
          className="absolute inset-y-0 right-0 pointer-events-none z-20 overflow-hidden"
          style={{ left: frameLeft }}
        >
          {/* Portrait-aspect rectangle centered in visible area; box-shadow dims outside */}
          <div
            className="absolute inset-y-0 left-1/2 -translate-x-1/2"
            style={{
              aspectRatio: "3 / 4",
              boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)",
              border: "1.5px solid rgba(255,255,255,0.35)",
              borderRadius: "4px",
            }}
          >
            {/* Rule-of-thirds line at 1/3 — guides face placement */}
            <div className="absolute top-1/3 left-0 right-0 border-t border-white/15" />
          </div>
        </div>
      )}

      <AvatarToolbar
        barRef={toolbarRef}
        botLabel={activeBotRecord?.name ?? activeBot ?? "Avatar"}
        models={availableModels}
        currentModelPath={modelPath}
        onModelSwitch={handleModelPick}
        avatar={botAvatar}
        bots={voiceBots}
        presets={effectivePresets}
        activePreset={activePreset}
        onPresetSelect={pickCamera}
        conversationOpen={chatOpen && !sheetCovered}
        onToggleConversation={pinnedChat ? undefined : toggleConversation}
        studioOpen={panelOpen}
        onToggleStudio={toggleStudio}
        speakBot={activeBot}
        posing={pose.posing}
        onTogglePose={modelType === "vrm" && modelLoaded ? togglePose : undefined}
        clipBarOn={clipBarOn}
        onToggleClipBar={toggleClipBar}
        pickerOpen={choosing}
        onModelPickerOpen={open => {
          setPickerBot(open ? pickerOwner : null);
          if (!open) setDismissed(companion);
        }}
      />

      {/* Shared chat input bar (TASK-426) — same Composer + send pipeline as
          the main chat UI, so the avatar submits identically and inherits the
          shared streaming-voice button. Anchored to the bottom, centered. */}
      <div ref={composerBarRef} className="absolute inset-x-0 bottom-0 z-40 pointer-events-none">
        {/* pb honors the iOS home-indicator safe area so the send bar never sits
            under it. Measured into --avatar-composer-h by the ResizeObserver, so
            the sheet + debug button ride above the padded height too. */}
        {/* Sent feedback and the spoken reply as a subtitle (TASK-3135). */}
        {/* The conversation is a side panel on desktop, so the subtitles stay
            over the body; on a phone it is a bottom sheet in their place. */}
        {!panelOpen && !pose.posing && (
          <div
            data-avatar-words=""
            className={`pointer-events-auto mx-auto mb-2 w-full max-w-[40rem] px-3.5${sheetOpen ? " hidden" : ""}`}
            // Clear of the open bot bar by however much the centred column reaches under it.
            style={{ paddingRight: "calc(0.875rem + max(0px, var(--app-bot-rail-width, 0px) - max(0px, (100% - 40rem) / 2)))" }}
          >
            <AvatarSubtitles
              key={activeBot} // the last bot's finished words go with it
              stream={activeReply}
              speaking={voiceSpeaking}
              voiceOn={voiceOffered && Boolean(selectedVoiceId) && (isInCall ? voiceTurnActive : speakResponses)}
              botName={activeBotRecord?.name ?? activeBot}
              inCall={isInCall}
              callReply={isInCall && callBot === activeBot ? callBotReply : ""}
              callHeard={callHeard}
              callHeardSent={callHeardSent}
              onOpenConversation={openConversation}
              onStopVoice={stopAvatarAudio}
              getSpokenText={getSpokenText}
              conversationVisible={paneOwnsVoice}
            />
          </div>
        )}
        {pinNotice && (
          <div className={`px-3.5 ${paneOwnsVoice ? "pb-[max(0.75rem,env(safe-area-inset-bottom))]" : "pb-2"}`}
            style={{ paddingRight: "calc(0.875rem + var(--app-bot-rail-width, 0px))" }}>{pinNotice}</div>
        )}
        {/* The bot bar stops above this, as it does above chat's box. The
            subtitles stay outside it, so speech never resizes the bar. */}
        <div ref={messageBoxRef} data-chat-bottom-stack={paneOwnsVoice && !pose.posing ? undefined : "true"}>
          {/* Pose mode's bar takes the chat box's place (TASK-3511); the
              composer stays mounted so its voice engine keeps speaking. */}
          {pose.posing && (
            <PoseBar
              driver={pose.driver}
              selected={pose.selected}
              view={pose.view}
              onView={pose.setView}
              showJoints={pose.showJoints}
              onShowJoints={pose.setShowJoints}
              narrow={pose.narrow}
              saved={pose.saved}
              onExit={leavePose}
            />
          )}
          {/* A pinned chat pane has the composer and voice engine (TASK-3272). */}
          {!paneOwnsVoice && <div data-composer-stack="" className={`pointer-events-auto pb-[env(safe-area-inset-bottom)]${pose.posing ? " hidden" : ""}`}>
            {/* The composer's answer mode needs its form here too (TASK-3306). */}
            <DockedQuestion botId={activeBot} />
            {/* Same composer voice as chat: its engine speaks the replies
                (TASK-3273), plus the mic and call controls (TASK-3135). */}
            <StandaloneComposer
              selectedBot={activeBot}
              selectedUser={selectedUser}
              showCallControls
              showBotPicker={false}
            />
          </div>}
        </div>
      </div>
      </>)}
      <AvatarConversation
        open={sheetOpen}
        covered={sheetCovered}
        botSlug={activeBot}
        onClose={() => setConversationOpen(false)}
        sheetRef={setSheetEl}
      />
      <AvatarControlPanel
        show={panelOpen}
        side={studioSide}
        onClose={() => setPanelOpen(false)}
        presets={effectivePresets}
        activePreset={activePreset}
        onPresetSelect={pickCamera}
        cameraPresets={cameraPresets}
        onSaveCameraPreset={handleSaveCameraPreset}
        onDeleteCameraPreset={handleDeleteCameraPreset}
        hasCameraView={hasCameraView}
        availableClips={clipChoices}
        activeClipName={activeClipName}
        onClipSelect={(name) => { if (pose.posing) setPosing(false); setActiveClipSource("user"); setActiveClipName(name); }}
        savedClipNames={pose.savedNames}
        onEditSaved={(name) => { setActiveClipName(null); setPanelOpen(false); pose.editSaved(name); }}
        onDeleteSaved={(name) => { void pose.deleteSaved(name).then((gone) => { if (gone && activeClipName === name) setActiveClipName(null); }); }}
        discovery={modelDiscovery}
        meshVisibility={meshVisibility}
        defaultMeshVisibility={defaultMeshVisibility}
        onMeshToggle={handleMeshToggle}
        onResetMeshes={handleResetMeshes}
        morphOverrides={morphOverrides}
        onMorphChange={handleMorphChange}
        onMorphPreview={handleMorphPreview}
        onResetMorphs={handleResetMorphs}
        materialOverrides={materialOverrides}
        onMaterialChange={handleMaterialChange}
        onResetMaterials={handleResetMaterials}
        styleLocks={styleLocks}
        onToggleStyleLock={handleToggleStyleLock}
        isVrm={modelType === "vrm"}
        armSpaceOffset={armSpaceOffset}
        onArmSpaceChange={handleArmSpaceChange}
        modelPresets={modelPresets}
        activeModelPresetId={activeModelPresetId}
        presetModified={presetModified}
        onLoadPreset={handleLoadPreset}
        onSavePreset={handleSavePreset}
        onSaveNewPreset={handleSaveNewPreset}
        onDeletePreset={handleDeletePreset}
        onRenamePreset={handleRenamePreset}
        sceneSettings={sceneSettings}
        onSceneSettingsChange={handleSceneSettingsChange}
        modelPath={modelPath}
        onMorphTargetOverrideChange={(mt) => setMorphTargetOverride(mt)}
        onBoneTest={handleBoneTest}
        onBonesTabChange={setBonesTabActive}
        onModelDeleted={handleModelDeleted}
        debugReadout={
          <div className="space-y-1 rounded-lg border border-cyan-300/20 bg-black/30 p-2 font-mono text-caption leading-4 text-cyan-50/90">
            <p><span className="text-cyan-300/70">bot:</span> {activeBot || "unset"}</p>
            <p><span className="text-cyan-300/70">voice:</span> {selectedVoiceId || "No voice selected"}</p>
            <p><span className="text-cyan-300/70">model:</span> {modelPath}</p>
            <p><span className="text-cyan-300/70">activePreset:</span> {activePreset.name} ({activePreset.id})</p>
            <p><span className="text-cyan-300/70">fov:</span> {sceneSettings.fov}</p>
            <p><span className="text-cyan-300/70">presets:</span> {presets.length}</p>
            <p><span className="text-cyan-300/70">modelLoaded:</span> {String(modelLoaded)}</p>
            {activeClipName ? <p><span className="text-cyan-300/70">clip:</span> {activeClipName}</p> : null}
            {hasCameraView ? <p className="break-words"><span className="text-cyan-300/70">camera:</span> <CameraReadoutText /></p> : null}
          </div>
        }
        onSnap={handleSnap}
        showFrame={showFrame}
        onToggleFrame={() => setShowFrame(f => !f)}
      />
    </div>
  );
}

/** TASK-3300: the words being heard on a call, shown above the desktop
 *  window's chat bar whether or not the frame is showing. */
function DesktopLiveWords() {
  const live = useVoiceCallControls((s) => s.liveUserText);
  if (!live) return null;
  return (
    <div
      aria-live="polite"
      style={{
        fontSize: 18, lineHeight: 1.35,
        position: "fixed", left: 8, right: 8, bottom: 150, zIndex: 51, padding: "6px 10px",
        borderRadius: 10, background: "rgba(16,20,48,.85)", color: "#dfe3ff", pointerEvents: "none",
      }}
    >
      {live}
    </div>
  );
}
