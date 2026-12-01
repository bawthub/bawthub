import { Component, type ReactNode } from "react";

/** A missing optional editor chunk must not discard an otherwise usable draft. */
export default class CronBoundary extends Component<{ children: ReactNode; compact?: boolean }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return this.props.compact ? null : <p role="alert" className="schedule-error">The calendar editor could not load. Use the advanced Unix expression below; server preview is still required before saving. Reload to retry the visual editor.</p>;
    return this.props.children;
  }
}
