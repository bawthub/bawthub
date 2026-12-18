import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  explicitParams, installModelControls, readControlsSpec, resolveControlValues,
  type ControlsRuntime, type ControlsSpec, type ControlValues,
} from "./modelControls";

const sameValues = (a: ControlValues, b: ControlValues) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

/** Bind a model's imported menu controls (`extras.bawthubControls`) and keep
 *  the scene in step with the saved values. No-op for models without one.
 *  `inherited`: what params the user never set show on the scene (a look saved
 *  before the model had controls), so the menu rows reflect the actual look. */
export function useModelControls(
  parser: GLTFParser | undefined,
  scene: THREE.Object3D,
  saved: ControlValues | undefined,
  /** A saved look with generic edits but no control values: render it on the
   *  file's state instead of the startup look. */
  legacyLook = false,
): { spec: ControlsSpec | null; reapply: () => void; inherited: ControlValues } {
  const spec = useMemo(() => (parser ? readControlsSpec(parser.json) : null), [parser]);
  const runtimeRef = useRef<ControlsRuntime | null>(null);
  const savedRef = useRef(saved);
  const legacyRef = useRef(legacyLook);
  useEffect(() => { legacyRef.current = legacyLook; });
  useEffect(() => { savedRef.current = saved; });
  const [inherited, setInherited] = useState<ControlValues>({});

  const run = useCallback((rt: ControlsRuntime, s: ControlsSpec, resync: boolean) => {
    const explicit = explicitParams(s, savedRef.current);
    rt.apply(resolveControlValues(s, savedRef.current), { resync, explicit, fileBase: legacyRef.current });
    const seen = rt.observe(explicit, legacyRef.current);
    setInherited((prev) => (sameValues(prev, seen) ? prev : seen));
  }, []);

  useEffect(() => {
    if (!spec || !parser) return;
    const rt = installModelControls(parser, scene, spec, { applyStartup: !legacyLook });
    run(rt, spec, false);
    runtimeRef.current = rt;
    return () => {
      rt.dispose();
      runtimeRef.current = null;
    };
  }, [parser, scene, spec, run, legacyLook]);

  useEffect(() => {
    savedRef.current = saved;
    if (spec && runtimeRef.current) run(runtimeRef.current, spec, false);
  }, [spec, saved, run]);

  // Controls the user set win over generic mesh visibility/morph edits for the
  // targets they claim (untouched defaults claim nothing); callers run this
  // after those edits apply.
  const reapply = useCallback(() => {
    if (spec && runtimeRef.current) run(runtimeRef.current, spec, true);
  }, [spec, run]);

  return { spec, reapply, inherited };
}
