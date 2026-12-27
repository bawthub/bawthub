"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAppStore } from "@/lib/useAppStore";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { LocalVideoFlow, waitForSwitch, type FlowResult, type PendingHandoff } from "./_lib/localVideoFlow";
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles, TriangleAlert } from "lucide-react";
import { AddLibraryModelDialog } from "@/app/models/AddLibraryModelDialog";
import { MediaModelPicker } from "@/app/models/MediaModelPicker";
import { defaultMediaModel, hasEnded, KIND_WORDS, mediaCompany, modelsOfKind, reloadMediaModels, useMediaModels, type MediaModel } from "@/app/models/mediaModels";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useMediaProviders } from "@/app/models/useMediaProviders";
import {
  mediaApi,
  type MediaGeneration,
  type MediaGenerationRequest,
} from "./_lib/mediaApi";
import {
  alternateModel,
  buildAlternateProviderRequest,
  providerOffReason,
} from "./_lib/providerSettings";
import {
  addItem, galleryItems, GENERATIONS_PER_PAGE, nextOffset, removeItem, replaceItems, type GenerationPages,
} from "./_lib/generationPages";
import { studioScope, supportedChoice, useStudioPreferences } from "./_lib/useStudioPreferences";
import PromptBar from "./_components/PromptBar";
import { modeFromPath } from "./StudioSubNav";
import GenerationCard from "./_components/GenerationCard";
import GalleryColumns from "./_components/GalleryColumns";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../tasks/_components/RetryButton";
import MediaLightbox from "./_components/MediaLightbox";
import LocalVideoPanel from "./_components/LocalVideoPanel";
import HandoffConfirmDialog from "./_components/HandoffConfirmDialog";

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
  const selectModel = useStudioPreferences((state) => state.selectModel);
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
  const [modelWindow, setModelWindow] = useState<"pick" | "add" | null>(null);
  const [rerunningId, setRerunningId] = useState<string | null>(null);

  const { data: providerData, refetch: refetchProviders } = useMediaProviders();
  const providers = useMemo(() => providerData?.providers ?? [], [providerData?.providers]);
  const { library } = useMediaModels();
  const canManage = useIsAdmin();
  const models = modelsOfKind(library, mode);
  // Studio's own choice, else the default everyone uses. A chosen one stays, and says why it can't run.
  const picked = models.find((item) => item.id === saved?.modelId);
  const fallback = defaultMediaModel(library, mode);
  const model = picked ?? fallback ?? models[0];
  // Keep the picked model's name current, for when it is gone.
  useEffect(() => {
    if (picked && picked.display_name !== saved?.modelName) selectModel(scope, picked);
  }, [picked, saved?.modelName, scope, selectModel]);
  const ended = !!model && hasEnded(model);
  const provider = model?.provider ?? "";
  const providerSettings = saved?.byProvider?.[provider];
  const selectedProvider = providers.find((item) => item.provider === provider);
  // TASK-3682: a provider that can't run here is off; say why instead of failing.
  const providerOff = providerOffReason(selectedProvider, providers, mode, canManage);
  // Someone removed the picked model: say which one runs instead, unless that one has a notice of its own.
  const removedPick = library && saved?.modelId !== undefined && !picked && fallback && !ended && !providerOff
    ? `${saved.modelName ?? "The model you picked"} was removed. Studio now uses ${fallback.display_name}, the default.` : null;
  // One tap out, right in the notice: on touch a draft hides the model picker.
  const switchTo = providerOff
    ? models.find((item) => item.provider !== provider && !hasEnded(item) && providers.some((other) => other.provider === item.provider && other.configured !== false))
    : undefined;
  const checkedOff = !!providerOff && stillOff === `${scope}:${provider}`;
  const localVideoOn = mode === "video" && provider === "local-video" && !providerOff;
  const aspectRatio = supportedChoice(providerSettings?.aspectRatio, selectedProvider?.aspect_ratios[mode],
    selectedProvider?.default_aspect_ratios[mode]);
  const resolution = supportedChoice(providerSettings?.resolution, selectedProvider?.resolutions[mode],
    selectedProvider?.default_resolutions[mode]);
  const duration = supportedChoice(providerSettings?.duration, selectedProvider?.durations?.[mode],
    selectedProvider?.default_durations?.[mode]) ?? 5;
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

  const handleModelChange = useCallback((next: MediaModel | null) => {
    selectModel(scope, next);
    setSubmissionError(null);
    setSubmissionNotice(null);
  }, [scope, selectModel, setSubmissionError, setSubmissionNotice]);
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

  const {
    data, isLoading, error: loadError, isFetching, refetch, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage,
  } = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => mediaApi.list({ media_type: mode, limit: GENERATIONS_PER_PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  const generations = useMemo(() => galleryItems(data), [data]);

  // Older ones load as the end of the gallery comes near; the button is the retry.
  const loadMoreRef = useCallback((element: HTMLButtonElement | null) => {
    if (!element || isFetching || isFetchNextPageError) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
    }, { rootMargin: "100% 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [isFetching, isFetchNextPageError, fetchNextPage]);

  const inProgress = generations.filter(
    (g) => g.status === "pending" || g.status === "processing",
  );

  useQuery({
    queryKey: ["media-generations-poll", mode, inProgress.map((g) => g.id)],
    queryFn: async () => {
      const results = await Promise.all(inProgress.map((g) => mediaApi.get(g.id)));
      queryClient.setQueryData(
        queryKey,
        (old: GenerationPages | undefined) => old && replaceItems(old, results),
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
        (old: GenerationPages | undefined) => addItem(old, newGen),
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
        // With no models at all, the server says how to add one.
        ...(model ? { provider: model.provider, model: model.model_id } : {}),
        media_type: mode,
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
      model,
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
      // Without the list, the chosen model and its sizes are unknown; don't pay for another one.
      if (!library) {
        reloadMediaModels();
        setSubmissionError("Your models haven't loaded yet, so nothing was sent. Checking again now. Try once more in a moment.");
        return false;
      }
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
              setSubmissionError(canManage ? "Install the local Wan 2.2 weights before generating video."
                : "The local Wan 2.2 weights aren't installed. An admin can install them here in Studio.");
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
    [submit, library, canManage, providerOff, provider, scope, localModel?.installed, queryClient, refetchProviders, setSubmissionNotice, setSubmissionError, setStillOff],
  );

  const handleAlternateRerun = useCallback(
    (generation: MediaGeneration) => {
      const alternate = alternateModel(generation.provider, library, providers);
      if (!alternate || createMutation.isPending) return;
      const { request, notice } = buildAlternateProviderRequest(generation, alternate.provider, alternate.model.model_id);
      setRerunningId(generation.id);
      setSubmissionNotice(notice ?? `Running the same image with ${alternate.provider.label}`);
      createMutation.mutate(request);
    },
    [createMutation, library, providers, setRerunningId, setSubmissionNotice],
  );

  const handleDelete = useCallback(
    async ({ id, made_in_chat }: MediaGeneration) => {
      setConfirmDeleteId(null);
      try {
        await mediaApi.delete(id);
        queryClient.setQueryData(
          queryKey,
          (old: GenerationPages | undefined) => old && removeItem(old, id),
        );
      } catch (err) {
        console.error("Failed to delete generation:", err);
        notifyRequestFailure(err, made_in_chat ? "Couldn't remove it from Studio" : "Couldn't delete the generation", { source: "Studio" });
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
  const isEmpty = !isLoading && !loadFailed && generations.length === 0;

  // Everything transient lives in the composer's fixed dock, never in the
  // page flow, so status changes don't shove the gallery around.
  const noModels = !!library && !models.length;
  const dock = (noModels || ended || removedPick || providerOff || localVideoOn || handoff || submissionNotice || submissionError) ? (
    <>
      {(noModels || ended) && (
        <div role="alert" className="flex items-center gap-3 rounded-xl border border-amber-300/25 bg-slate-900/90 px-3 py-1 text-label text-amber-100">
          <TriangleAlert className="h-4 w-4 shrink-0 text-amber-300" />
          <span className="min-w-0 flex-1 break-words py-1">{model ? `${mediaCompany(model.provider)} no longer offers ${model.display_name}.` : `There are no ${KIND_WORDS[mode].one} models yet.${canManage ? "" : " An admin can add one in Settings → Models."}`}</span>
          {(model || canManage) && <button type="button" aria-haspopup="dialog" onClick={() => setModelWindow(model ? "pick" : "add")}
            className="min-h-11 shrink-0 rounded-lg px-2 font-medium text-cyan-200 hover:bg-cyan-400/10 focus-visible:outline-2 focus-visible:outline-cyan-300">
            {model ? "Pick another" : "Add model"}
          </button>}
        </div>
      )}
      {removedPick && (
        <div className="rounded-xl bg-slate-900/90">
          <Notice tone="warning" live onDismiss={() => selectModel(scope, null)}
            action={<button type="button" aria-haspopup="dialog" onClick={() => setModelWindow("pick")}
              className="min-h-9 rounded-lg px-2 text-label font-medium text-cyan-200 hover:bg-cyan-400/10 focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11">
              Pick another
            </button>}>
            {removedPick}
          </Notice>
        </div>
      )}
      {providerOff && !ended && (
        <div role={checkedOff ? "alert" : "status"} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-300/25 bg-slate-900/90 px-3 py-2 text-body text-amber-100">
          <span className="min-w-0 flex-[1_1_16rem] break-words py-1">{checkedOff ? `Checked again: ${providerOff.text}` : providerOff.text}</span>
          {switchTo && <button type="button" onClick={() => handleModelChange(switchTo)}
            className="inline-flex min-h-11 items-center text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">
            Switch to {switchTo.display_name}
          </button>}
          {providerOff.needsKey && canManage && <Link to="/settings/models" className="inline-flex min-h-11 items-center text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">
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
          install={canManage ? { run: () => installModel.mutate(), pending: installModel.isPending, error: installModel.error } : undefined}
          remove={canManage ? { run: () => removeModel.mutate(), pending: removeModel.isPending, error: removeModel.error } : undefined}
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
        <div className="rounded-xl bg-slate-900/90">
          <Notice tone={submissionError ? "error" : "info"} live
            onDismiss={handoffBusy ? undefined : () => { setSubmissionError(null); setSubmissionNotice(null); }}>
            {submissionError || submissionNotice}
          </Notice>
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
            <span>Choose a model below</span>
          </div>
        </div>
      )}

      {loadFailed && (
        <div className="mx-auto max-w-xl px-3 py-10 sm:px-4">
          <Notice tone="error" title={mode === "image" ? "Couldn't load your images" : "Couldn't load your videos"} action={<RetryButton onRetry={() => void refetch()} retrying={isFetching} />}>{loadError.message}</Notice>
        </div>
      )}

      {!isEmpty && !loadFailed && (
        <div className="@container px-3 pb-6 sm:px-4 lg:px-6">
          <GalleryColumns>
            {generations.map((gen) => {
              const alternate = gen.media_type === "image" ? alternateModel(gen.provider, library, providers) : undefined;
              return (
                <GenerationCard
                  key={gen.id}
                  gen={gen}
                  fallbackDuration={duration}
                  confirmingDelete={confirmDeleteId === gen.id}
                  onOpen={() => setSelectedGen(gen)}
                  onUsePrompt={() => handleUsePrompt(gen.prompt)}
                  onAskDelete={() => setConfirmDeleteId(gen.id)}
                  onConfirmDelete={() => handleDelete(gen)}
                  onCancelDelete={() => setConfirmDeleteId(null)}
                  alternateLabel={alternate?.provider.label}
                  onRerun={() => handleAlternateRerun(gen)}
                  rerunDisabled={createMutation.isPending}
                  rerunning={rerunningId === gen.id}
                />
              );
            })}
          </GalleryColumns>
          {hasNextPage && (
            <button ref={loadMoreRef} type="button" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}
              className="mx-auto flex min-h-11 items-center px-4 text-caption text-white/55 hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
              {isFetchingNextPage ? "Loading…" : isFetchNextPageError ? "Couldn't load more. Try again" : "Show more"}
            </button>
          )}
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
        model={model ? { name: model.display_name, provider: model.provider, ended } : null}
        onPickModel={() => setModelWindow("pick")}
        pickingModel={modelWindow !== null}
        aspectRatio={aspectRatio ?? ""}
        aspectOptions={aspectOptions}
        onAspectRatioChange={handleAspectChange}
        duration={duration}
        onDurationChange={handleDurationChange}
        durationOptions={durationOptions}
        imageInput={(selectedProvider?.image_input ?? true) && model?.image_input !== false}
        onExpand={mode === "video" ? handleExpandPrompt : undefined}
        onHeightChange={setPromptBarHeight}
        dock={dock}
        negativePrompt={negativePrompt}
        onNegativePromptChange={selectedProvider?.negative_prompt && mode === "video" ? handleNegativeChange : undefined}
        resolution={resolution ?? ""}
        resolutionOptions={resolutionOptions}
        onResolutionChange={handleResolutionChange}
      />

      {modelWindow === "pick" && (
        <MediaModelPicker kind={mode} use="studio" value={saved?.modelId ?? null}
          onPick={handleModelChange}
          onClose={() => setModelWindow(null)} onAddModel={canManage ? () => setModelWindow("add") : undefined} />
      )}
      {modelWindow === "add" && (
        <AddLibraryModelDialog start={{ kind: mode }} onClose={() => setModelWindow(null)}
          onMediaAdded={(added) => selectModel(studioScope(selectedUser, added.kind), added)} />
      )}

      {selectedGen && (
        <MediaLightbox
          generation={selectedGen}
          onClose={() => setSelectedGen(null)}
          onDelete={() => {
            setSelectedGen(null);
            handleDelete(selectedGen);
          }}
          onUsePrompt={(text) => {
            setSelectedGen(null);
            handleUsePrompt(text);
          }}
          alternateLabel={selectedGen.media_type === "image" ? alternateModel(selectedGen.provider, library, providers)?.provider.label : undefined}
          rerunning={rerunningId === selectedGen.id}
          onRerun={() => {
            handleAlternateRerun(selectedGen);
            setSelectedGen(null);
          }}
        />
      )}
    </div>
  );
}
