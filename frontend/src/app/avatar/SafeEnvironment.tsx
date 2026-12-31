import React, { Suspense, useDeferredValue } from "react";
import { Environment } from "@react-three/drei";
import { environmentFile } from "./environments";

/** Reflection lighting is a separate download. When that fails the scene
 *  goes on with its own lights; without this the error took the whole page down
 *  (TASK-3889). Keyed by preset, so picking another one tries again. */
class EnvironmentBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) {
    console.warn("[avatar] reflection lighting unavailable:", error.message);
  }
  render() { return this.state.failed ? null : this.props.children; }
}

/**
 * Only this waits for the image (TASK-4979). Waiting any higher hides the whole
 * canvas, and the avatar's group, whose `visible` prop is false, then never
 * shows again. The deferred preset keeps the old lighting until the new is in.
 */
export default function SafeEnvironment({ preset }: { preset: string }) {
  const shown = useDeferredValue(preset);
  const file = environmentFile(shown);
  return (
    <Suspense fallback={null}>
      {file && (
        <EnvironmentBoundary key={shown}>
          <Environment files={file} />
        </EnvironmentBoundary>
      )}
    </Suspense>
  );
}
