/** AG Grid handles descending order; compare only the numeric TASK-N suffix here. */
export function compareTaskIds(a: string | null | undefined, b: string | null | undefined): number {
  const left = a ?? "";
  const right = b ?? "";
  const leftMatch = /^TASK-(\d+)$/.exec(left);
  const rightMatch = /^TASK-(\d+)$/.exec(right);
  if (leftMatch && rightMatch) {
    const leftNumber = Number(leftMatch[1]);
    const rightNumber = Number(rightMatch[1]);
    if (Number.isSafeInteger(leftNumber) && Number.isSafeInteger(rightNumber)) {
      return leftNumber - rightNumber;
    }
  }
  return left.localeCompare(right);
}
