import { Navigate } from "react-router-dom";
import { useAppStore } from "@/app/useAppStore";
import { useStudioPreferences } from "./_lib/useStudioPreferences";
import { modeHref } from "./StudioSubNav";

/** Root Studio link returns to the last visited mode; explicit mode URLs win. */
export default function StudioEntry() {
  const user = useAppStore((state) => state.selectedUser);
  const lastMode = useStudioPreferences((state) => state.lastModeByUser?.[user || "__default__"]);
  return <Navigate to={modeHref(lastMode === "video" ? "video" : "image")} replace />;
}
