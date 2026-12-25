"use client";

import { Component, createRef, type ReactNode } from "react";

type Props = { order: string; className: string; children: ReactNode };
type Scrolled = { el: Element; top: number; left: number }[];

/**
 * The row of chat panes. A new pane order moves panes in the page, and the
 * browser scrolls a moved element back to its top, so every scrolled part is
 * put back where it was (TASK-4056). A class, because only
 * getSnapshotBeforeUpdate can read the positions before React moves anything.
 */
export class PaneRow extends Component<Props> {
  private row = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(prev: Props): Scrolled | null {
    if (prev.order === this.props.order || !this.row.current) return null;
    return [...this.row.current.querySelectorAll("*")]
      .filter((el) => el.scrollTop || el.scrollLeft)
      .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  }

  componentDidUpdate(_prev: Props, _state: unknown, scrolled: Scrolled | null) {
    for (const { el, top, left } of scrolled ?? []) {
      if (el.scrollTop !== top) el.scrollTop = top;
      if (el.scrollLeft !== left) el.scrollLeft = left;
    }
  }

  render() {
    return <div ref={this.row} className={this.props.className}>{this.props.children}</div>;
  }
}
