import { create } from "zustand";

/**
 * Where the avatar camera is, as text. It moves on every step of a drag, so it
 * lives outside the viewer's state: only the lines that print it re-render.
 */
export const useCameraReadout = create<{ text: string }>(() => ({ text: "" }));

type Point = { x: number; y: number; z: number };
const point = ({ x, y, z }: Point) => `[${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}]`;

export function showCamera(position: Point, target: Point): void {
  useCameraReadout.setState({ text: `pos ${point(position)}  tgt ${point(target)}` });
}

export function clearCamera(): void {
  useCameraReadout.setState({ text: "" });
}

/** True once a camera has reported a view, so there is one to save. */
export const useHasCameraView = () => useCameraReadout((state) => state.text !== "");

export function CameraReadoutText() {
  return useCameraReadout((state) => state.text);
}
