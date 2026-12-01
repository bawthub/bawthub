export type FileTypeIconName =
  | "console"
  | "css"
  | "database"
  | "docker"
  | "file"
  | "font"
  | "html"
  | "image"
  | "javascript"
  | "json"
  | "license"
  | "lock"
  | "makefile"
  | "markdown"
  | "npm"
  | "pdf"
  | "prisma"
  | "python"
  | "react"
  | "react-ts"
  | "toml"
  | "typescript"
  | "vite"
  | "xml"
  | "yaml";

const EXTENSION_ICONS: Record<string, FileTypeIconName> = {
  bash: "console",
  cjs: "javascript",
  css: "css",
  cts: "typescript",
  db: "database",
  dockerfile: "docker",
  eot: "font",
  fish: "console",
  gif: "image",
  htm: "html",
  html: "html",
  ico: "image",
  jpeg: "image",
  jpg: "image",
  js: "javascript",
  json: "json",
  jsonc: "json",
  jsx: "react",
  lock: "lock",
  md: "markdown",
  mdx: "markdown",
  mjs: "javascript",
  mts: "typescript",
  pdf: "pdf",
  png: "image",
  prisma: "prisma",
  py: "python",
  sh: "console",
  sql: "database",
  sqlite: "database",
  sqlite3: "database",
  svg: "image",
  toml: "toml",
  ts: "typescript",
  tsx: "react-ts",
  ttf: "font",
  wasm: "file",
  webp: "image",
  woff: "font",
  woff2: "font",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  zsh: "console",
};

function basename(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1)?.toLowerCase() ?? "";
}

export function resolveFileTypeIcon(path: string): FileTypeIconName {
  const name = basename(path);
  if (!name) return "file";

  if (name === "dockerfile" || name === "containerfile" || name.endsWith(".dockerfile")) return "docker";
  if (/^(docker-)?compose([.-].+)?\.ya?ml$/.test(name)) return "docker";
  if (name === "makefile" || name.startsWith("makefile.")) return "makefile";
  if (name === "schema.prisma") return "prisma";
  if (/^vite\.config\./.test(name)) return "vite";
  if (/^tsconfig(?:\..+)?\.json$/.test(name)) return "typescript";
  if (/^(package|npm-shrinkwrap)\.json$/.test(name)) return "npm";
  if (/^(package-lock\.json|pnpm-lock\.ya?ml|yarn\.lock|bun\.lockb?)$/.test(name)) return "lock";
  if (/^readme(?:\..+)?$/.test(name)) return "markdown";
  if (/^(license|licence)(?:\..+)?$/.test(name)) return "license";

  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return EXTENSION_ICONS[extension] ?? "file";
}
