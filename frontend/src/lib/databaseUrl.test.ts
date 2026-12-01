import assert from "node:assert/strict";
import test from "node:test";
import { nodePgConnectionString, resolveDatabaseUrl } from "./databaseUrl";

test("valid DATABASE_URL is returned unchanged", () => {
  const url = "postgresql://u:p@db:5432/app?sslmode=require";
  assert.equal(resolveDatabaseUrl({ DATABASE_URL: url }), url);
});

test("repair keeps the URL's own database name and query params", () => {
  const out = resolveDatabaseUrl({
    DATABASE_URL: "postgresql://u:pa/ss@db:5432/realdb?sslmode=require&schema=app",
    POSTGRES_DB: "other",
  });
  assert.equal(out, "postgresql://u:pa%2Fss@db:5432/realdb?sslmode=require&schema=app");
});

test("repair without a db name uses POSTGRES_DB, not a host-specific default", () => {
  assert.equal(resolveDatabaseUrl({ DATABASE_URL: "postgres://u:pa/ss@db:5432" }),
    "postgresql://u:pa%2Fss@db:5432/postgres?schema=public");
  assert.equal(resolveDatabaseUrl({ DATABASE_URL: "postgres://u:pa/ss@db:5432", POSTGRES_DB: "x" }),
    "postgresql://u:pa%2Fss@db:5432/x?schema=public");
});

test("POSTGRES credentials use a portable database default and preserve configured names", () => {
  const env = { POSTGRES_USER: "app", POSTGRES_PASSWORD: "pa/ss", POSTGRES_HOST: "db" };
  assert.equal(resolveDatabaseUrl(env),
    "postgresql://app:pa%2Fss@db:5432/postgres?schema=public");
  assert.equal(resolveDatabaseUrl({ ...env, POSTGRES_DB: "tenant" }),
    "postgresql://app:pa%2Fss@db:5432/tenant?schema=public");
});

test("node-pg string opts libpq-compatible sslmode into libpq semantics", () => {
  const out = new URL(nodePgConnectionString("postgresql://u:p@db:5432/app?schema=public&sslmode=require"));
  assert.equal(out.searchParams.get("uselibpqcompat"), "true");
  assert.equal(out.searchParams.get("sslmode"), "require");
  for (const url of [
    "postgresql://u:p@db:5432/app?schema=public",
    "postgresql://u:p@db:5432/app?sslmode=verify-full",
    "postgresql://u:p@db:5432/app?sslmode=require&uselibpqcompat=false",
    "",
  ]) assert.equal(nodePgConnectionString(url), url);
});
