import { useCallback, useRef } from "react";
import { openMicStream } from "./micOpusRecorder";

export const useMicrophoneAccess = () => {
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
      mediaStream.current = await openMicStream();
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  }, [releaseMicrophoneProbe]);

  return { askMicrophoneAccess, releaseMicrophoneProbe };
};
