/**
 * How far the mouse moves before a press becomes a drag, on anything that can
 * also be clicked (TASK-4934). A hand slips up to about 10 px in a quick click;
 * a lower limit loses that click without a word.
 */
export const MOUSE_DRAG_START_PX = 12;
