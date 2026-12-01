/** Isolated real-component fixture. All state is local; the runner blocks APIs.
 * Mount with Vite and advance the browser clock to test the reveal boundary. */
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueuedSteerStatus } from "./QueuedSteerStatus";
import { useQueuedSteers, type QueuedSteer } from "./turns/queuedSteers";

export function mountSteeringRevealFixture(width: number) {
  const originalMessages = useQueuedSteers.getState().messages;
  const host = document.createElement("div");
  host.style.cssText = `width:${width}px;padding:16px;background:#111827;color:white`;
  document.body.append(host);
  const root = createRoot(host);
  let messageId = "steering-fixture-a";
  let entry: QueuedSteer = {
    botId: "fixture", userId: "fixture", turnId: "fixture-turn-a",
    state: "queued", canCancel: true, canEscalate: true,
  };
  const onDelete = () => { throw new Error("Fixture must not cancel real messages"); };
  const render = () => flushSync(() => {
    useQueuedSteers.setState({ messages: { [messageId]: entry } });
    root.render(<div>
      <div data-message>Fixture user message</div>
      <button data-before>Unrelated message action</button>
      <QueuedSteerStatus messageId={messageId} onDelete={onDelete} />
      <button data-after>Next unrelated action</button>
    </div>);
  });
  render();
  const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("[data-steering-controls] button"));
  let initialButtons = buttons();
  return {
    sample: () => {
      const controls = host.querySelector<HTMLElement>("[data-steering-controls]");
      const rect = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        revealed: controls ? getComputedStyle(controls).visibility === "visible" : null,
        inert: controls?.inert ?? null,
        ariaHidden: controls?.getAttribute("aria-hidden") ?? null,
        label: host.querySelector('[role="status"] > span')?.textContent,
        buttons: buttons().map(button => ({ text: button.textContent, ...rect(button) })),
        sameNodes: buttons().every((button, index) => initialButtons[index] === button),
        row: rect(host), after: rect(host.querySelector("[data-after]")!),
        overflow: host.scrollWidth > host.clientWidth,
      };
    },
    focusBefore: () => host.querySelector<HTMLButtonElement>("[data-before]")!.focus(),
    focusLabel: () => document.activeElement?.textContent,
    complete: () => { entry = { ...entry, state: "started" }; render(); },
    replace: () => {
      messageId = "steering-fixture-b";
      entry = { ...entry, turnId: "fixture-turn-b", state: "queued" };
      render();
      initialButtons = buttons();
    },
    cleanup: () => {
      flushSync(() => root.unmount());
      useQueuedSteers.setState({ messages: originalMessages });
      host.remove();
    },
  };
}
