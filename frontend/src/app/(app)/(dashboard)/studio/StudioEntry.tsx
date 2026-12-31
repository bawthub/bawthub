import { Navigate, useLocation } from "react-router-dom";
import { useAppStore } from "@/lib/useAppStore";
import { useStudioPreferences } from "./_lib/useStudioPreferences";
import { modeHref } from "./StudioSubNav";

/** Bare /media returns to the last visited mode, keeping ?query and #hash; explicit mode URLs win. */
export default function StudioEntry() {
  const { search, hash } = useLocation();
  const user = useAppStore((state) => state.selectedUser);
  const lastMode = useStudioPreferences((state) => state.lastModeByUser?.[user || "__default__"]);
  return <Navigate to={{ pathname: modeHref(lastMode === "video" ? "video" : "image"), search, hash }} replace />;
}
