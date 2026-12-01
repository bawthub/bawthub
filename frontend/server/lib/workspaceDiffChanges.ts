import { diffLines } from "diff";

export type WorkspaceLineChange = {
  kind: "+" | "-";
  text: string;
  hunk: number;
  line: number;
};

function splitChangeLines(value: string): string[] {
  return value.replace(/\n$/, "").split("\n").map((line) => `${line}\n`);
}

export function workspaceLineChanges(oldText: string, newText: string): WorkspaceLineChange[] {
  const changes = diffLines(oldText, newText);
  const output: WorkspaceLineChange[] = [];
  let oldLine = 1;
  let newLine = 1;
  let hunk = 0;
  let index = 0;
  while (index < changes.length) {
    const change = changes[index];
    if (!change.added && !change.removed) {
      const count = change.count ?? splitChangeLines(change.value).length;
      oldLine += count;
      newLine += count;
      index += 1;
      continue;
    }

    hunk += 1;
    while (index < changes.length && changes[index].removed) {
      const lines = splitChangeLines(changes[index].value);
      lines.forEach((text, offset) => output.push({ kind: "-", text, hunk, line: oldLine + offset }));
      oldLine += lines.length;
      index += 1;
    }
    while (index < changes.length && changes[index].added) {
      const lines = splitChangeLines(changes[index].value);
      lines.forEach((text, offset) => output.push({ kind: "+", text, hunk, line: newLine + offset }));
      newLine += lines.length;
      index += 1;
    }
  }
  return output;
}
