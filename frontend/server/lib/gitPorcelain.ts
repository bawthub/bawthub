/** Paths named by `git status --porcelain=v2` entry lines (headers skipped). */
export function porcelainPaths(stdout: string): string[] {
  const paths: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    // "1 XY sub mH mI mW hH hI path", "u XY sub m1 m2 m3 mW h1 h2 h3 path", "? path".
    const fields = line[0] === "1" ? 8 : line[0] === "u" ? 10 : line[0] === "?" || line[0] === "!" ? 1 : -1;
    if (fields < 0) continue;
    let index = -1;
    for (let i = 0; i < fields; i++) {
      index = line.indexOf(" ", index + 1);
      if (index < 0) break;
    }
    if (index >= 0) paths.push(line.slice(index + 1));
  }
  return paths;
}
