/** The titles a failed turn's line starts with (llm-bawt `service/model_failure.py`). */
const MODEL_FAILURE_LINE =
  /^⚠️ \*\*(?:Model not answering|Model too slow|Model temporarily unavailable|Model out of room)\*\* — /m;

/** How that message names the model, for places that get it without its title. */
const MODEL_FAILURE_REASON = /'s model(?: \(.+?\))? (?:isn't answering|didn't answer)/;

export function detectModelFailure(text: string | null | undefined): boolean {
  return !!text && MODEL_FAILURE_LINE.test(text);
}

/** Whether a failed delivery's reason already says what happened and what to do. */
export function isModelFailureReason(reason: string | null | undefined): boolean {
  return !!reason && MODEL_FAILURE_REASON.test(reason);
}
