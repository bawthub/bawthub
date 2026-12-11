import { useState, useCallback, useRef } from "react";

type MicrophoneAccessType = "unknown" | "granted" | "refused";

export const useMicrophoneAccess = () => {
  const [microphoneAccess, setMicrophoneAccess] =
    useState<MicrophoneAccessType>("unknown");

  const mediaStream = useRef<MediaStream | null>(null);

  // TASK-2997: the probe stream stays open until the caller has opened its
  // own recorder. Stopping it right away let Android drop the call's audio
  // route (communication mode 3 -> 0 -> 3) between the probe and the
  // recorder, so output jumped headset -> speaker -> headset at every call
  // start. The caller releases it once the recorder is up, or on failure.
  const releaseMicrophoneProbe = useCallback(() => {
    mediaStream.current?.getTracks().forEach((track) => track.stop());
    mediaStream.current = null;
  }, []);

  const askMicrophoneAccess = useCallback(async () => {
    releaseMicrophoneProbe();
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
          noiseSuppression: true,
        }
      });
      setMicrophoneAccess("granted");
      return true;
    } catch (e) {
      console.error(e);
      setMicrophoneAccess("refused");
      return false;
    }
  }, [releaseMicrophoneProbe]);

  return {
    microphoneAccess,
    askMicrophoneAccess,
    releaseMicrophoneProbe,
    mediaStream,
  };
};
