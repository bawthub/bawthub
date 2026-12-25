"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAppStore } from "@/app/useAppStore";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { LocalVideoFlow, waitForSwitch, type FlowResult, type PendingHandoff } from "./_lib/localVideoFlow";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles, X } from "lucide-react";
import {
  FALLBACK_MEDIA_PROVIDERS,
  mediaApi,
  type MediaGeneration,
  type MediaGenerationRequest,
  type MediaProviderCapabilities,
  type MediaProviderId,
} from "./_lib/mediaApi";
import {
  alternateProvider,
  buildAlternateProviderRequest,
  providerOffReason,
} from "./_lib/providerSettings";
import { studioScope, supportedChoice, supportedDuration, useStudioPreferences } from "./_lib/useStudioPreferences";
import PromptBar from "./_components/PromptBar";
import { modeFromPath } from "./StudioSubNav";
import GenerationCard from "./_components/GenerationCard";
import ErrorState from "../tools/_components/ErrorState";
import RetryButton from "../tasks/_components/RetryButton";
import MediaLightbox from "./_components/MediaLightbox";
import LocalVideoPanel from "./_components/LocalVideoPanel";
import HandoffConfirmDialog from "./_components/HandoffConfirmDialog";

type Mode = "image" | "video";

const MODE_DEFAULTS: Record<Mode, { aspectRatio: string; resolution: string }> = {
  image: { aspectRatio: "2:3", resolution: "1k" },
  video: { aspectRatio: "16:9", resolution: "720p" },
};

export default function StudioPage() {
  const queryClient = useQueryClient();
  const selectedUser = useAppStore((state) => state.selectedUser);
  const localFlow = useRef(new LocalVideoFlow(mediaApi));
  const rechecking = useRef(false);
  const [handoff, setHandoff] = useState<PendingHandoff | null>(null);
  const [handoffBusy, setHandoffBusy] = useState(false);

  // The sub-nav route owns the mode; the page just follows the URL.
  const { pathname } = useLocation();
  const mode = modeFromPath(pathname);
  const scope = studioScope(selectedUser, mode);
  const setLastMode = useStudioPreferences((state) => state.setLastMode);
  useEffect(() => { setLastMode(selectedUser, mode); }, [mode, selectedUser, setLastMode]);
  const saved = useStudioPreferences((state) => state.byScope[scope]);
  const selectProvider = useStudioPreferences((state) => state.selectProvider);
  const setOptions = useStudioPreferences((state) => state.setOptions);
  const setDraft = useStudioPreferences((state) => state.setDraft);
  const setOriginal = useStudioPreferences((state) => state.setOriginal);
  const [selectedGen, setSelectedGen] = useState<MediaGeneration | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Bumping `id` re-triggers the composer's prefill effect even for the same text.
  const [promptSeed, setPromptSeed] = useState<{ text: string; id: number } | null>(
    null,
  );

  // Measured height of the fixed prompt bar; pads the gallery so nothing sits under it.
  const [promptBarHeight, setPromptBarHeight] = useState(160);
  const [submissionNotice, setSubmissionNotice] = useState<string | null>(null);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  // A finished notice ("Video submitted…") has said its piece; don't let it hold
  // composer space. Errors and in-progress notices stay until dismissed/replaced.
  useEffect(() => {
    if (!submissionNotice || handoffBusy) return;
    const timer = setTimeout(() => setSubmissionNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [submissionNotice, handoffBusy]);
  // The scope and provider Generate last re-checked and found still off.
  const [stillOff, setStillOff] = useState<string | null>(null);
  const [rerunningId, setRerunningId] = useState<string | null>(null);

  const { data: providerData, refetch: refetchProviders } = useQuery({
    queryKey: ["media-providers"],
    queryFn: () => mediaApi.providers(),
    // Re-read on every Studio visit, inside the app-wide freshness window
    // too: a key added in Settings turns a provider on.
    staleTime: 0,
    refetchOnMount: "always",
  });
  const providers = useMemo(
    () => providerData?.providers ?? FALLBACK_MEDIA_PROVIDERS,
    [providerData?.providers],
  );
  // An explicit choice stays (it says why it's off); otherwise prefer one that can run.
  const ready = (item: MediaProviderCapabilities) => item.configured !== false;
  const provider: MediaProviderId = (
    providers.find((item) => item.provider === saved?.provider && item.media_types.includes(mode))
    ?? providers.find((item) => item.provider === providerData?.default_provider && item.media_types.includes(mode) && ready(item))
    ?? providers.find((item) => item.media_types.includes(mode) && ready(item))
    ?? providers.find((item) => item.media_types.includes(mode))
  )?.provider ?? "grok";
  const providerSettings = saved?.byProvider?.[provider];
  const selectedProvider = providers.find((item) => item.provider === provider);
  // TASK-3682: a provider that can't run here is off; say why instead of failing.
  const providerOff = providerOffReason(selectedProvider, providers, mode);
  // One tap out, right in the notice: on touch a draft hides the provider picker.
  const switchTo = providerOff
    ? providers.find((item) => item.provider !== provider && item.media_types.includes(mode) && ready(item))
    : undefined;
  const checkedOff = !!providerOff && stillOff === `${scope}:${provider}`;
  const localVideoOn = mode === "video" && provider === "local-video" && !providerOff;
  const aspectRatio = supportedChoice(providerSettings?.aspectRatio, selectedProvider?.aspect_ratios[mode],
    selectedProvider?.default_aspect_ratios[mode] ?? MODE_DEFAULTS[mode].aspectRatio);
  const resolution = supportedChoice(providerSettings?.resolution, selectedProvider?.resolutions[mode],
    selectedProvider?.default_resolutions[mode] ?? MODE_DEFAULTS[mode].resolution);
  const duration = supportedDuration(providerSettings?.duration, selectedProvider?.durations?.[mode],
    selectedProvider?.default_durations?.[mode] ?? 5);
  const negativePrompt = providerSettings?.negativePrompt ?? "";
  const { data: localModel, error: localModelError } = useQuery({
    queryKey: ["local-video-model"],
    queryFn: () => mediaApi.localVideoModel(),
    enabled: localVideoOn,
    // No timer (TASK-1184): re-read with the `gpu` topic below and on
    // app:resync. Download progress has no server event yet (follow-up).
    retry: false,
  });
  const { data: gpuStatus, error: gpuStatusError } = useQuery({
    queryKey: ["local-video-gpu"],
    queryFn: () => mediaApi.localVideoGpu(),
    enabled: localVideoOn,
    // No timer (TASK-1184): phase, ownership and job changes arrive as
    // state_changed `gpu` (TASK-2109) and re-read the readings with them;
    // app:resync repairs gaps. VRAM/temperature are as of that read.
    retry: false,
  });
  useLiveRefresh(() => {
    void queryClient.invalidateQueries({ queryKey: ["local-video-gpu"] });
    void queryClient.invalidateQueries({ queryKey: ["local-video-model"] });
  }, {
    stateTopics: ["gpu"],
    enabled: localVideoOn,
  });
  const installModel = useMutation({
    mutationFn: () => mediaApi.installLocalVideoModel(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["local-video-model"] }),
  });
  const removeModel = useMutation({
    mutationFn: () => mediaApi.removeLocalVideoModel(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["local-video-model"] }),
  });

  const imageProviders = useMemo(
    () => providers.filter((item) => item.media_types.includes("image")),
    [providers],
  );
  const providerOptions = useMemo(
    () => providers
      .filter((item) => item.media_types.includes(mode))
      .map((item) => ({ value: item.provider, label: item.label })),
    [mode, providers],
  );
  const aspectOptions = useMemo(
    () =>
      (selectedProvider?.aspect_ratios[mode] ?? []).map((value) => ({
        value,
        label: value,
      })),
    [mode, selectedProvider],
  );
  const resolutionOptions = useMemo(
    () =>
      (selectedProvider?.resolutions[mode] ?? []).map((value) => ({
        value,
        label: value.toUpperCase(),
      })),
    [mode, selectedProvider],
  );

  const durationOptions = useMemo(() => {
    const supported = selectedProvider?.durations?.[mode];
    return supported?.length
      ? supported.map((value) => ({ value: String(value), label: `${value}s` }))
      : undefined;
  }, [mode, selectedProvider]);

  const handleExpandPrompt = useCallback(
    (text: string, sourceImage?: string) =>
      mediaApi
        .expandPrompt({ prompt: text, media_type: mode, duration, aspect_ratio: aspectRatio,
          source_image: sourceImage })
        .then((result) => result.prompt),
    [aspectRatio, duration, mode],
  );

  const queryKey = useMemo(() => ["media-generations", mode] as const, [mode]);

  const handleProviderChange = useCallback(
    (nextProvider: string) => {
      if (!providers.some((item) => item.provider === nextProvider && item.media_types.includes(mode))) return;
      selectProvider(scope, nextProvider);
      setSubmissionError(null);
      setSubmissionNotice(null);
    },
    [mode, providers, scope, selectProvider, setSubmissionError, setSubmissionNotice],
  );
  const handleAspectChange = useCallback((value: string) =>
    setOptions(scope, provider, { aspectRatio: value }), [scope, provider, setOptions]);
  const handleResolutionChange = useCallback((value: string) =>
    setOptions(scope, provider, { resolution: value }), [scope, provider, setOptions]);
  const handleDurationChange = useCallback((value: number) =>
    setOptions(scope, provider, { duration: value }), [scope, provider, setOptions]);
  const handleNegativeChange = useCallback((value: string) =>
    setOptions(scope, provider, { negativePrompt: value }), [scope, provider, setOptions]);
  const handleDraftChange = useCallback((value: string) => setDraft(scope, value), [scope, setDraft]);
  const handleOriginalChange = useCallback((value: string | null) => setOriginal(scope, value), [scope, setOriginal]);

  const { data, isLoading, error: loadError, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: () => mediaApi.list({ media_type: mode, limit: 60 }),
  });

  const generations = useMemo(() => data?.items ?? [], [data?.items]);
  const sortedGenerations = useMemo(
    () =>
      [...generations].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      ),
    [generations],
  );

  const inProgress = generations.filter(
    (g) => g.status === "pending" || g.status === "processing",
  );

  useQuery({
    queryKey: ["media-generations-poll", mode, inProgress.map((g) => g.id)],
    queryFn: async () => {
      const results = await Promise.all(inProgress.map((g) => mediaApi.get(g.id)));
      queryClient.setQueryData(
        queryKey,
        (old: { items: MediaGeneration[]; total: number } | undefined) => {
          if (!old) return old;
          const updated = new Map(results.map((r) => [r.id, r]));
          return {
            ...old,
            items: old.items.map((item) => updated.get(item.id) ?? item),
          };
        },
      );
      return results;
    },
    // No timer: the server polls providers and every status write publishes
    // state_changed `media` (TASK-2109), handled below with app:resync.
    enabled: inProgress.length > 0,
  });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["media-generations"] }); }, {
    stateTopics: ["media"],
  });

  const createMutation = useMutation({
    mutationFn: (req: MediaGenerationRequest) => mediaApi.create(req),
    onMutate: () => setSubmissionError(null),
    onSuccess: (newGen) => {
      setRerunningId(null);
      queryClient.setQueryData(
        ["media-generations", newGen.media_type],
        (old: { items: MediaGeneration[]; total: number } | undefined) => {
          if (!old) return { items: [newGen], total: 1 };
          // The row's own `media` state event can refetch the list before
          // this response lands; replace rather than duplicate it.
          const rest = old.items.filter((item) => item.id !== newGen.id);
          const added = rest.length === old.items.length ? 1 : 0;
          return { ...old, items: [newGen, ...rest], total: old.total + added };
        },
      );
    },
    onError: (error: Error) => {
      setRerunningId(null);
      setSubmissionError(error.message);
    },
  });

  // Settles the composer's pending submit once a GPU consent dialog resolves.
  const pendingSubmit = useRef<((ok: boolean) => void) | null>(null);
  const settlePendingSubmit = useCallback((ok: boolean) => {
    pendingSubmit.current?.(ok);
    pendingSubmit.current = null;
  }, []);

  /** true: accepted; false: failed; null: waiting on the consent dialog. */
  const runLocalFlow = useCallback(async (step: () => Promise<FlowResult>, notice: string): Promise<boolean | null> => {
    if (localFlow.current.busy) return false;
    setHandoffBusy(true);
    setSubmissionError(null);
    setSubmissionNotice(notice);
    try {
      const result = await step();
      if (result?.kind === "submitted") {
        await queryClient.invalidateQueries({ queryKey: ["media-generations", "video"] });
        setSubmissionNotice("Video submitted. Progress appears below.");
      } else if (result?.kind === "restoring") {
        setSubmissionNotice("Switching back to voice. Progress shows in the GPU panel.");
        // Restore runs server-side after consent; report its end state, not a guess.
        const final = await waitForSwitch(mediaApi.localVideoGpu,
          (status) => queryClient.setQueryData(["local-video-gpu"], status));
        if (final.owner === "voice" && final.phase === "idle") setSubmissionNotice("Voice is back. Moshi has the GPU again.");
        else throw new Error(final.last_error || "Switching back to voice didn't finish. Check the GPU panel.");
      } else {
        setSubmissionNotice(null);
        return localFlow.current.pending ? null : false;
      }
      return true;
    } catch (error) {
      setSubmissionNotice(null);
      setSubmissionError(error instanceof Error ? error.message : "The GPU switch failed. Check the GPU panel before retrying.");
      return false;
    } finally {
      setHandoff(localFlow.current.pending);
      setHandoffBusy(false);
      void queryClient.invalidateQueries({ queryKey: ["local-video-gpu"] });
    }
  }, [queryClient, setHandoffBusy, setSubmissionError, setSubmissionNotice, setHandoff]);


  const submit = useCallback(
    (prompt: string, sourceImage?: string, originalPrompt?: string): Promise<boolean> | boolean => {
      const request: MediaGenerationRequest = {
        prompt,
        ...(originalPrompt ? { original_prompt: originalPrompt } : {}),
        ...(selectedProvider?.negative_prompt && negativePrompt.trim()
          ? { negative_prompt: negativePrompt.trim() } : {}),
        provider,
        media_type: mode,
        model: selectedProvider?.default_models[mode],
        aspect_ratio: aspectRatio,
        resolution,
        source_image: sourceImage,
        ...(mode === "video" ? { duration } : {}),
      };
      // Resolve false on rejection so the composer keeps the prompt for a retry.
      if (provider === "local-video") {
        return new Promise<boolean>((resolve) => {
          void runLocalFlow(() => localFlow.current.begin(request, selectedUser), "Checking the GPU…").then((ok) => {
            if (ok === null) pendingSubmit.current = resolve;
            else resolve(ok);
          });
        });
      }
      return createMutation.mutateAsync(request).then(() => true, () => false);
    },
    [
      createMutation,
      runLocalFlow,
      selectedUser,
      mode,
      provider,
      selectedProvider,
      aspectRatio,
      resolution,
      duration,
      negativePrompt,
    ],
  );

  const handleSubmit = useCallback(
    (prompt: string, sourceImage?: string, originalPrompt?: string): Promise<boolean> | boolean => {
      setSubmissionNotice(null);
      setSubmissionError(null);
      if (!providerOff && (provider !== "local-video" || localModel?.installed)) {
        return submit(prompt, sourceImage, originalPrompt);
      }
      if (rechecking.current) return false;
      rechecking.current = true;
      setStillOff(null);
      // What was missing may have been added since Studio last looked (even while it
      // stayed open): Generate is an explicit action, so check again and
      // refuse only if it is still missing.
      const check = async (): Promise<boolean> => {
        if (providerOff) {
          const { data, isError } = await refetchProviders();
          const fresh = data?.providers.find((item) => item.provider === provider);
          if (isError || !fresh || fresh.configured === false) {
            // The notice stays, with its way forward.
            setStillOff(`${scope}:${provider}`);
            return false;
          }
        }
        if (provider === "local-video") {
          // While the service was off its model was never read; ask before calling it missing.
          try {
            const model = await queryClient.fetchQuery({
              queryKey: ["local-video-model"], queryFn: () => mediaApi.localVideoModel(), staleTime: 0,
            });
            if (!model.installed) {
              setSubmissionError("Install the local Wan 2.2 weights before generating video.");
              return false;
            }
          } catch {
            setSubmissionError("Couldn't check whether the local video model is installed. Try again.");
            return false;
          }
        }
        return submit(prompt, sourceImage, originalPrompt);
      };
      return check().finally(() => { rechecking.current = false; });
    },
    [submit, providerOff, provider, scope, localModel?.installed, queryClient, refetchProviders, setSubmissionNotice, setSubmissionError],
  );

  const handleAlternateRerun = useCallback(
    (generation: MediaGeneration, target?: MediaProviderCapabilities) => {
      const alternate = target ?? alternateProvider(generation.provider, imageProviders);
      if (!alternate || createMutation.isPending) return;
      const { request, notice } = buildAlternateProviderRequest(generation, alternate);
      setRerunningId(generation.id);
      setSubmissionNotice(notice ?? `Running the same image with ${alternate.label}`);
      createMutation.mutate(request);
    },
    [createMutation, imageProviders, setRerunningId, setSubmissionNotice],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setConfirmDeleteId(null);
      try {
        await mediaApi.delete(id);
        queryClient.setQueryData(
          queryKey,
          (old: { items: MediaGeneration[]; total: number } | undefined) => {
            if (!old) return old;
            return {
              ...old,
              items: old.items.filter((item) => item.id !== id),
              total: Math.max(old.total - 1, 0),
            };
          },
        );
      } catch (err) {
        console.error("Failed to delete generation:", err);
        notifyRequestFailure(err, "Couldn't delete the generation", { source: "Studio" });
      }
    },
    [queryClient, queryKey, setConfirmDeleteId],
  );

  const handleUsePrompt = useCallback((text: string) => {
    if (!text) return;
    setPromptSeed((prev) => ({ text, id: (prev?.id ?? 0) + 1 }));
  }, [setPromptSeed]);

  // A failed load is not an empty gallery; items already loaded stay on screen.
  const loadFailed = !!loadError && !data;
  const isEmpty = !isLoading && !loadFailed && sortedGenerations.length === 0;

  // Everything transient lives in the composer's fixed dock, never in the
  // page flow, so status changes don't shove the gallery around.
  const dock = (providerOff || localVideoOn || handoff || submissionNotice || submissionError) ? (
    <>
      {providerOff && (
        <div role={checkedOff ? "alert" : "status"} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-300/25 bg-slate-900/90 px-3 py-2 text-body text-amber-100">
          <span className="min-w-0 flex-[1_1_16rem] break-words py-1">{checkedOff ? `Checked again: ${providerOff.text}` : providerOff.text}</span>
          {switchTo && <button type="button" onClick={() => handleProviderChange(switchTo.provider)}
            className="inline-flex min-h-11 items-center text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">
            Switch to {switchTo.label}
          </button>}
          {providerOff.needsKey && <Link to="/settings/models" className="inline-flex min-h-11 items-center text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">
            Open Settings → Models
          </Link>}
        </div>
      )}
      {localVideoOn && (
        <LocalVideoPanel
          model={localModel} modelError={localModelError}
          gpu={gpuStatus} gpuError={gpuStatusError}
          busy={handoffBusy || !!handoff}
          onRestore={() => void runLocalFlow(() => localFlow.current.beginRestore(selectedUser), "Checking the GPU…")}
          install={{ run: () => installModel.mutate(), pending: installModel.isPending, error: installModel.error }}
          remove={{ run: () => removeModel.mutate(), pending: removeModel.isPending, error: removeModel.error }}
        />
      )}
      {handoff && (
        <HandoffConfirmDialog pending={handoff} busy={handoffBusy}
          onConfirm={() => void runLocalFlow(() => localFlow.current.approve(),
            handoff.kind === "video" ? "Switching the GPU to video, then submitting the render…" : "Starting the switch back to voice…")
            .then((ok) => settlePendingSubmit(ok === true))}
          onCancel={() => {
            localFlow.current.cancel();
            setHandoff(null);
            // The composer still holds the prompt; cancelling just keeps it.
            settlePendingSubmit(false);
          }} />
      )}
      {(submissionNotice || submissionError) && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-body ${
            submissionError
              ? "border-red-300/25 bg-red-950/80 text-red-100"
              : "border-cyan-300/25 bg-slate-900/90 text-cyan-100"
          }`}
          role={submissionError ? "alert" : "status"}
        >
          <span className="min-w-0 flex-1 break-words py-1">{submissionError || submissionNotice}</span>
          {!handoffBusy && (
            <button type="button" aria-label="Dismiss"
              onClick={() => { setSubmissionError(null); setSubmissionNotice(null); }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </>
  ) : undefined;

  return (
    <div
      className="relative min-h-[calc(100vh-8rem)]"
      style={{ paddingBottom: promptBarHeight + 16 }}
    >
      {isLoading && (
        <div className="flex items-center justify-center py-20">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-500/30 border-t-cyan-400" />
        </div>
      )}

      {isEmpty && (
        <div className="flex flex-col items-center justify-center px-4 py-24 text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-cyan-300/30 bg-cyan-500/10">
            <Sparkles className="h-8 w-8 text-cyan-200/80" />
          </div>
          <h2 className="mb-1.5 text-title font-semibold text-white/80">
            Imagine something
          </h2>
          <p className="max-w-xs text-body text-white/40">
            Describe {mode === "image" ? "an image" : "a scene"} below and tap
            send. Switch between Image and Video, and set the aspect ratio and
            resolution — all right in the bar.
          </p>
          <div className="mt-4 flex items-center gap-1.5 text-caption text-cyan-100/65">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Choose a provider below</span>
          </div>
        </div>
      )}

      {loadFailed && (
        <div className="mx-auto max-w-xl px-3 py-10 sm:px-4">
          <ErrorState
            title={mode === "image" ? "Couldn't load your images" : "Couldn't load your videos"}
            message={loadError.message}
            action={<RetryButton onRetry={() => void refetch()} retrying={isFetching} />}
          />
        </div>
      )}

      {!isEmpty && !loadFailed && (
        <div className="px-3 pb-6 sm:px-4 lg:px-6">
          <div className="columns-2 gap-3 sm:columns-3 lg:columns-4 [&>*]:mb-3">
            {sortedGenerations.map((gen) => {
              const alternate = gen.media_type === "image" ? alternateProvider(gen.provider, imageProviders) : undefined;
              return (
                <GenerationCard
                  key={gen.id}
                  gen={gen}
                  fallbackDuration={duration}
                  confirmingDelete={confirmDeleteId === gen.id}
                  onOpen={() => setSelectedGen(gen)}
                  onUsePrompt={() => handleUsePrompt(gen.prompt)}
                  onAskDelete={() => setConfirmDeleteId(gen.id)}
                  onConfirmDelete={() => handleDelete(gen.id)}
                  onCancelDelete={() => setConfirmDeleteId(null)}
                  alternateLabel={alternate?.label}
                  onRerun={() => handleAlternateRerun(gen)}
                  rerunDisabled={createMutation.isPending}
                  rerunning={rerunningId === gen.id}
                />
              );
            })}
          </div>
        </div>
      )}

      <PromptBar
        key={scope}
        mode={mode}
        onSubmit={handleSubmit}
        seed={promptSeed}
        draft={saved?.draft ?? ""}
        onDraftChange={handleDraftChange}
        initialOriginal={saved?.original}
        onOriginalChange={handleOriginalChange}
        attachmentScope={`__studio-imagine__:${scope}`}
        disabled={createMutation.isPending || handoffBusy || !!handoff}
        provider={provider}
        providerOptions={providerOptions}
        onProviderChange={handleProviderChange}
        aspectRatio={aspectRatio}
        aspectOptions={aspectOptions}
        onAspectRatioChange={handleAspectChange}
        duration={duration}
        onDurationChange={handleDurationChange}
        durationOptions={durationOptions}
        imageInput={selectedProvider?.image_input ?? true}
        onExpand={mode === "video" ? handleExpandPrompt : undefined}
        onHeightChange={setPromptBarHeight}
        dock={dock}
        negativePrompt={negativePrompt}
        onNegativePromptChange={selectedProvider?.negative_prompt && mode === "video" ? handleNegativeChange : undefined}
        resolution={resolution}
        resolutionOptions={resolutionOptions}
        onResolutionChange={handleResolutionChange}
      />

      {selectedGen && (
        <MediaLightbox
          generation={selectedGen}
          onClose={() => setSelectedGen(null)}
          onDelete={(id) => {
            setSelectedGen(null);
            handleDelete(id);
          }}
          onUsePrompt={(text) => {
            setSelectedGen(null);
            handleUsePrompt(text);
          }}
          alternateProvider={
            selectedGen.media_type === "image"
              ? alternateProvider(selectedGen.provider, imageProviders)
              : undefined
          }
          rerunning={rerunningId === selectedGen.id}
          onRerun={(target) => {
            handleAlternateRerun(selectedGen, target);
            setSelectedGen(null);
          }}
        />
      )}
    </div>
  );
}
