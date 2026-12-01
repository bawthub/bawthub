import { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { detectFirstRun, type FirstRunStatus } from "./firstRun";
import { RecoverySurface } from "@/lib/RecoverySurface";

export default function FirstRunGate({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [status, setStatus] = useState<FirstRunStatus | null>(null);

  useEffect(() => {
    let active = true;

    void detectFirstRun().then((nextStatus) => {
      if (active) setStatus(nextStatus);
    });

    return () => {
      active = false;
    };
  }, []);

  if (!status) {
    return <RecoverySurface phase="setup" />;
  }

  if (status.state === "setup-required") {
    return <Navigate to="/setup" replace state={{ from: location.pathname }} />;
  }

  return children;
}
