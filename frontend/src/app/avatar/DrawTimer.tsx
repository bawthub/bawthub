import { useEffect, useRef } from "react";
import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { forgetDraws, noteDraw, noteFrame } from "./mouthLag";

const TIME_EVERY_MS = 1000;
const LOOK_EVERY_MS = 4;
const GIVE_UP_MS = 1000;

/** Put inside the avatar's Canvas: times one draw a second, so the mouth can start
 * that much earlier where the voice allows it (mouthLag.ts). */
export default function DrawTimer() {
  const gl = useThree((s) => s.gl);
  const drawnAt = useRef(0);

  useFrame(() => {
    const now = performance.now();
    if (drawnAt.current) noteFrame((now - drawnAt.current) / 1000);
    drawnAt.current = now;
  });

  useEffect(() => {
    const context = gl.getContext() as WebGL2RenderingContext;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedAt = 0;
    const stop = addAfterEffect(() => {
      const from = drawnAt.current;
      if (timer || !from || from - timedAt < TIME_EVERY_MS) return;
      timedAt = from;
      const fence = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) return;
      context.flush();
      const look = () => {
        timer = undefined;
        const took = performance.now() - from;
        const done = context.getSyncParameter(fence, context.SYNC_STATUS) === context.SIGNALED;
        if (done) noteDraw(took / 1000);
        if (done || took > GIVE_UP_MS || context.isContextLost()) context.deleteSync(fence);
        else timer = setTimeout(look, LOOK_EVERY_MS);
      };
      timer = setTimeout(look, 0);
    });
    return () => {
      stop();
      clearTimeout(timer);
      forgetDraws();
    };
  }, [gl]);
  return null;
}
