import React from "react";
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

export default function SafeEnvironment({ preset }: { preset: string }) {
  const file = environmentFile(preset);
  if (!file) return null;
  return (
    <EnvironmentBoundary key={preset}>
      <Environment files={file} />
    </EnvironmentBoundary>
  );
}
