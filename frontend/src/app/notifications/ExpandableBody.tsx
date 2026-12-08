import { useState, type KeyboardEvent, type MouseEvent } from "react";

/** Long enough that three clamped lines may hide part of it. */
const LONG = 140;

/**
 * TASK-2921: a bell item's text, clamped to three lines with a More/Less
 * toggle so the full text can be read without leaving the bell. The toggle
 * sits inside the item's button, so it stops the click from opening the item.
 */
export default function ExpandableBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const toggle = (event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    event.preventDefault();
    setOpen((value) => !value);
  };
  return (
    <>
      <div className={`mt-0.5 whitespace-pre-line break-words text-caption text-white/65 ${open ? "" : "line-clamp-3"}`}>{text}</div>
      {text.length > LONG && (
        <span
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") toggle(event); }}
          className="mt-0.5 inline-block text-caption font-medium text-cyan-200/80 hover:text-cyan-100"
        >
          {open ? "Less" : "More"}
        </span>
      )}
    </>
  );
}

