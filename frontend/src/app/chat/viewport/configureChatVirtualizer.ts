import type { Virtualizer } from "@tanstack/react-virtual";

/** This is an INSTANCE callback in virtual-core, not a useVirtualizer option.
 * Until the live tail is part of the virtual row model, the chat controller
 * owns both anchoring and following. Never run both engines concurrently. */
export function configureChatVirtualizer(instance: Virtualizer<HTMLDivElement, Element>): void {
  instance.shouldAdjustScrollPositionOnItemSizeChange = () => false;
}
