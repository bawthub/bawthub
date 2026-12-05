import clsx from "clsx";
import type { ReactNode } from "react";

/**
 * Desktop uses the space (design-system.md): related cards sit side by side
 * once the nearest `@container` is desktop-wide (56rem), and stack on phone.
 * `split` sets the column ratio; cards align to their own height.
 */
const SPLITS = {
  even: "@[56rem]:grid-cols-2",
  aside: "@[56rem]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]",
  main: "@[56rem]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]",
} as const;

export default function DesktopColumns({ children, split = "even", className }: {
  children: ReactNode;
  split?: keyof typeof SPLITS;
  className?: string;
}) {
  return <div className={clsx("grid min-w-0 grid-cols-1 gap-3 @[56rem]:items-start", SPLITS[split], className)}>{children}</div>;
}
