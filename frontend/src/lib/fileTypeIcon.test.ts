import assert from "node:assert/strict";
import test from "node:test";

import { resolveFileTypeIcon } from "./fileTypeIcon";

test("resolveFileTypeIcon handles common source extensions", () => {
  assert.equal(resolveFileTypeIcon("src/App.tsx"), "react-ts");
  assert.equal(resolveFileTypeIcon("src/App.jsx"), "react");
  assert.equal(resolveFileTypeIcon("src/index.ts"), "typescript");
  assert.equal(resolveFileTypeIcon("scripts/run.py"), "python");
  assert.equal(resolveFileTypeIcon("styles/main.css"), "css");
});

test("resolveFileTypeIcon prioritizes exact and compound filenames", () => {
  assert.equal(resolveFileTypeIcon("Dockerfile"), "docker");
  assert.equal(resolveFileTypeIcon("deploy/api.dockerfile"), "docker");
  assert.equal(resolveFileTypeIcon("docker-compose.yml"), "docker");
  assert.equal(resolveFileTypeIcon("compose.override.yaml"), "docker");
  assert.equal(resolveFileTypeIcon("package.json"), "npm");
  assert.equal(resolveFileTypeIcon("pnpm-lock.yaml"), "lock");
  assert.equal(resolveFileTypeIcon("vite.config.ts"), "vite");
  assert.equal(resolveFileTypeIcon("tsconfig.app.json"), "typescript");
  assert.equal(resolveFileTypeIcon("prisma/schema.prisma"), "prisma");
});

test("resolveFileTypeIcon recognizes documentation and metadata names", () => {
  assert.equal(resolveFileTypeIcon("README.md"), "markdown");
  assert.equal(resolveFileTypeIcon("LICENSE"), "license");
  assert.equal(resolveFileTypeIcon("Makefile"), "makefile");
  assert.equal(resolveFileTypeIcon("config/settings.toml"), "toml");
});

test("resolveFileTypeIcon normalizes windows paths and falls back safely", () => {
  assert.equal(resolveFileTypeIcon("src\\assets\\logo.webp"), "image");
  assert.equal(resolveFileTypeIcon("generated/output.unknown"), "file");
  assert.equal(resolveFileTypeIcon(""), "file");
});
