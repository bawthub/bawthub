import { useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  installStyleLayers, readStyleSpec, resolveStyleValues,
  type StyleRuntime, type StyleSpec, type StyleValues,
} from "./styleLayers";

/** Patch a loaded glTF/VRM with its declared style layers and keep the
 *  shader in step with the saved control values. No-op for models without
 *  an `extras.bawthubStyle` block. */
export function useStyleLayers(
  parser: GLTFParser | undefined,
  scene: THREE.Object3D,
  saved: StyleValues | undefined,
): { spec: StyleSpec | null; ready: boolean } {
  const spec = useMemo(() => (parser ? readStyleSpec(parser.json) : null), [parser]);
  const [runtime, setRuntime] = useState<StyleRuntime | null>(null);
  // The spec whose install failed; its controls would do nothing, so hide them.
  const [failedSpec, setFailedSpec] = useState<StyleSpec | null>(null);
  const savedRef = useRef(saved);
  useEffect(() => { savedRef.current = saved; });

  useEffect(() => {
    if (!spec || !parser) return;
    let cancelled = false;
    let rt: StyleRuntime | null = null;
    installStyleLayers(parser, scene, spec).then((r) => {
      if (cancelled) { r.dispose(); return; }
      rt = r;
      r.apply(resolveStyleValues(spec, savedRef.current));
      setRuntime(r);
    }).catch((err) => {
      console.warn("[avatar] style layers unavailable; keeping the baked look", err);
      if (!cancelled) setFailedSpec(spec);
    });
    return () => {
      cancelled = true;
      rt?.dispose();
      setRuntime(null);
    };
  }, [parser, scene, spec]);

  useEffect(() => {
    if (spec && runtime) runtime.apply(resolveStyleValues(spec, saved));
  }, [spec, runtime, saved]);

  // Ready once the saved look is on the shader (or there's nothing to install),
  // so the model isn't shown with its baked style first.
  const ready = !spec || !parser || runtime !== null || failedSpec === spec;
  return { spec: spec && spec !== failedSpec ? spec : null, ready };
}
