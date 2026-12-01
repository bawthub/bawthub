export type PathTreeNode<T extends { path: string }> =
  | {
      type: "directory";
      name: string;
      path: string;
      fileCount: number;
      children: PathTreeNode<T>[];
    }
  | {
      type: "file";
      file: T;
    };

type MutableDirectory<T extends { path: string }> = {
  name: string;
  path: string;
  fileCount: number;
  children: Array<MutableDirectory<T> | { file: T }>;
  directories: Map<string, MutableDirectory<T>>;
};

function createDirectory<T extends { path: string }>(
  name: string,
  path: string,
): MutableDirectory<T> {
  return { name, path, fileCount: 0, children: [], directories: new Map() };
}

function freezeDirectory<T extends { path: string }>(
  directory: MutableDirectory<T>,
): PathTreeNode<T> {
  return {
    type: "directory",
    name: directory.name,
    path: directory.path,
    fileCount: directory.fileCount,
    children: directory.children.map((child) =>
      "file" in child
        ? { type: "file", file: child.file }
        : freezeDirectory(child),
    ),
  };
}

/** Build a stable directory tree while preserving leaf identity and input order. */
export function buildPathTree<T extends { path: string }>(
  files: T[],
): PathTreeNode<T>[] {
  const root = createDirectory<T>("", "");

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    const basename = parts.pop();
    if (!basename) continue;

    let directory = root;
    directory.fileCount += 1;

    for (const part of parts) {
      const path = directory.path ? `${directory.path}/${part}` : part;
      let child = directory.directories.get(part);
      if (!child) {
        child = createDirectory(part, path);
        directory.directories.set(part, child);
        directory.children.push(child);
      }
      child.fileCount += 1;
      directory = child;
    }

    directory.children.push({ file });
  }

  return root.children.map((child) =>
    "file" in child
      ? { type: "file", file: child.file }
      : freezeDirectory(child),
  );
}

/**
 * Collapse chains of single-child directories into one row so a tree like
 * `frontend > src > app > (app) > (dashboard) > repos > page.tsx` renders as
 * `frontend/src/app/(app)/(dashboard)/repos > page.tsx`. A directory is merged
 * with its only child when that child is itself a directory; anything with
 * multiple children (or a lone file child) is left alone. `path` and
 * `fileCount` follow the deepest merged node; `name` is joined with `/`.
 */
export function compactPathTree<T extends { path: string }>(
  nodes: PathTreeNode<T>[],
): PathTreeNode<T>[] {
  return nodes.map(compactNode);
}

function compactNode<T extends { path: string }>(
  node: PathTreeNode<T>,
): PathTreeNode<T> {
  if (node.type === "file") return node;
  let name = node.name;
  let path = node.path;
  let fileCount = node.fileCount;
  let children = node.children.map(compactNode);
  while (children.length === 1 && children[0].type === "directory") {
    const only = children[0];
    name = `${name}/${only.name}`;
    path = only.path;
    fileCount = only.fileCount;
    children = only.children;
  }
  return { type: "directory", name, path, fileCount, children };
}
