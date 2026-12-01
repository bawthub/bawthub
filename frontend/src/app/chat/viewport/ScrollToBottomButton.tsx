"use client";

import { useEffect } from "react";
import { ArrowDownToLine } from "lucide-react";
import { notifyBotRailBounds } from "../../(app)/botRailFill";
import styles from "./ChatNavigator.module.css";

export interface ScrollToBottomButtonProps {
  show: boolean;
  isLocked: boolean;
  onClick: () => void;
  bottomOffset?: number;
}

/**
 * Jump-to-tail for scroll surfaces without a composer (activity inspectors).
 * The main chat's navigation lives in the composer (ChatNavigatorBar).
 */
export default function ScrollToBottomButton({ show, onClick, bottomOffset }: ScrollToBottomButtonProps) {
  useEffect(() => {
    notifyBotRailBounds();
    return notifyBotRailBounds;
  }, [show, bottomOffset]);
  if (!show) return null;
  return (
    <div
      data-chat-scroll-controls=""
      className={styles.root}
      style={{ bottom: bottomOffset != null ? `${bottomOffset + 8}px` : "5rem" }}
    >
      <button type="button" className={`floating-glass-surface ${styles.latest}`}
        aria-label="Follow latest message" title="Return to latest and follow new messages"
        onClick={onClick}>
        <ArrowDownToLine size={16} /><span>Latest</span>
      </button>
    </div>
  );
}
