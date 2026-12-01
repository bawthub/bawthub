"use client";

import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Rendered instead of children after a caught error. */
  fallback?: ReactNode;
  /** Notified once when an error is caught (e.g. to disable the feature). */
  onError?: (error: Error) => void;
}

interface State {
  hasError: boolean;
}

/**
 * Error boundary for the Live2D PIP (TASK-459). The pixi/WebGL renderer can
 * throw on constrained devices (iOS GPU-process loss, WebGL context exhaustion,
 * driver quirks). Without a boundary such a throw unmounts the whole app
 * subtree — i.e. "dev crashed". This contains the blast radius to the PIP: on
 * error we render the fallback (nothing) and the rest of the app keeps working.
 */
export default class PipErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("[live2d-pip] renderer crashed, hiding PIP:", error);
    this.props.onError?.(error);
  }

  render() {
    if (this.state.hasError) return this.props.fallback ?? null;
    return this.props.children;
  }
}
