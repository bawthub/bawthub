import { useEffect, useRef } from "react";
import { usePathname } from "@/lib/routing";

/** For a popup over a page: going to another page closes it. */
export function useCloseOnNavigate(onClose: () => void): void {
  const pathname = usePathname();
  const openedOn = useRef(pathname);
  useEffect(() => { if (pathname !== openedOn.current) onClose(); }, [pathname, onClose]);
}
