import type { ReactNode } from "react";
import { BrowserRouter } from "react-router-dom";

/**
 * The app's router. It opens a page at once: by default React Router navigates
 * in a transition, which every streamed word interrupts, so while a reply
 * streamed beside it a new chat waited out React's 5 s limit with nothing on
 * screen (TASK-4907).
 */
export function AppRouter({ children }: { children: ReactNode }) {
  return <BrowserRouter useTransitions={false}>{children}</BrowserRouter>;
}
