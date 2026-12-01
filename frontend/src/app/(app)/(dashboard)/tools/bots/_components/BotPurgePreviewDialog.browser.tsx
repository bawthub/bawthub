import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BotPurgePreviewControl } from "./BotPurgePreviewDialog";

/** Synthetic fixture only; API interception is installed before mounting.
 * A narrow container-qualified pane proves the modal escapes to the viewport. */
export function mountPurgePreviewFixture() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let select: (slug: string) => void = () => {};
  function Fixture() {
    const [slug, setSlug] = useState("fixture-alpha");
    select = setSlug;
    return <div style={{ containerType: "inline-size", maxWidth: 420, padding: 16 }}>
      <BotPurgePreviewControl key={slug} slug={slug} onDeleted={() => {}} />
    </div>;
  }
  root.render(<Fixture />);
  return { select: (slug: string) => select(slug), cleanup: () => { root.unmount(); container.remove(); } };
}
