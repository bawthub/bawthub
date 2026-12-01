"use client";

import React from "react";

export interface ComposerWidget {
  id: string;
  content: React.ReactNode;
  hideWhenTyping?: boolean;
  showOnMobile?: boolean;
}

interface ComposerWidgetRailProps {
  isMobile: boolean;
  isTyping: boolean;
  widgets: ComposerWidget[];
}

/**
 * Shared layout and visibility policy for composer status widgets.
 *
 * The rail always dissolves into the composer's flex row so a visible context
 * widget does not create a dedicated second row in split or compact layouts.
 * The textarea owns the flexible space and yields room to these fixed-size
 * widgets. Widgets can opt out of mobile without duplicating device checks at
 * each call site.
 */
export default function ComposerWidgetRail({
  isMobile,
  isTyping,
  widgets,
}: ComposerWidgetRailProps): React.ReactElement | null {
  const visibleWidgets = widgets.filter(
    (widget) =>
      widget.content != null &&
      (!isMobile || widget.showOnMobile !== false) &&
      !(isTyping && widget.hideWhenTyping),
  );
  if (visibleWidgets.length === 0) return null;

  return (
    <div className="contents" data-composer-widget-rail="">
      {visibleWidgets.map((widget) => (
        <div key={widget.id} className="shrink-0 self-center">
          {widget.content}
        </div>
      ))}
    </div>
  );
}
