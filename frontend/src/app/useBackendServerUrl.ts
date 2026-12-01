import { useState } from "react";
import { usesVoiceProxy } from "./voiceProxyMode";
const computeBackendServerUrl = (): string | null => {
  if (typeof window === "undefined") return null;
  const isInDocker = usesVoiceProxy();
  const prefix = isInDocker ? "/api" : "";

  const backendUrl = new URL("", window.location.href);
  if (!isInDocker) {
    backendUrl.port = "8000";
  }
  backendUrl.pathname = prefix;
  backendUrl.search = ""; // strip any query parameters
  return backendUrl.toString().replace(/\/$/, ""); // remove trailing slash
};

export const useBackendServerUrl = () => {
  // Compute the backend URL on first render via a lazy initialiser so we don't
  // need a useEffect → setState pair (which would trigger a cascading render).
  const [backendServerUrl] = useState<string | null>(computeBackendServerUrl);
  return backendServerUrl;
};

/** http(s)://… backend URL → ws(s)://… for the backend's WebSocket routes. */
export const toWsUrl = (httpUrl: string): string => httpUrl.replace(/^http/, "ws");
