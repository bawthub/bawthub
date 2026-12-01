import { useState, useCallback, useRef } from "react";

type MicrophoneAccessType = "unknown" | "granted" | "refused";

export const useMicrophoneAccess = () => {
  const [microphoneAccess, setMicrophoneAccess] =
    useState<MicrophoneAccessType>("unknown");

  const mediaStream = useRef<MediaStream | null>(null);

  const askMicrophoneAccess = useCallback(async () => {
    try {
      mediaStream.current = await window.navigator.mediaDevices.getUserMedia({
        audio: {
          // Match the recorder's constraints (micOpusRecorder.ts) so the
          // permission probe binds to the same endpoint we'll actually record
          // from. See the comment there for why `deviceId: "default"` matters
          // on Chromium/Windows.
          deviceId: { ideal: "default" },
          channelCount: 1,
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: false,
        }
      });
      mediaStream.current.getTracks().forEach((track) => track.stop());
      mediaStream.current = null;
      setMicrophoneAccess("granted");
      return true;
    } catch (e) {
      console.error(e);
      setMicrophoneAccess("refused");
      return false;
    }
  }, []);

  return {
    microphoneAccess,
    askMicrophoneAccess,
    mediaStream,
  };
};
