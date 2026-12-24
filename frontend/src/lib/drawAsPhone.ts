/**
 * Drawing for a phone frame (TASK-3876). A static drawing (mockup tags) can't
 * measure the frame it will be shown in, so components that pick their layout
 * from the viewport start from this instead. Rendering is synchronous, so the
 * flag only ever covers the drawing that set it; the live app always reads false.
 */
let phone = false;

export const isDrawnAsPhone = (): boolean => phone;

export function drawAsPhone<T>(value: boolean, draw: () => T): T {
  const before = phone;
  phone = value;
  try {
    return draw();
  } finally {
    phone = before;
  }
}
