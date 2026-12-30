import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import sharp from "sharp";
import { hiddenBots } from "../middleware/hiddenBots";
import { parseSend, webPushRoutes } from "../routes/web-push";
import { avatarPng, botPicturePath } from "./botPicture";
import type { AppEnv } from "./env";
import { setRequestUser, setSignInStatus } from "./identity/requestUser";

// TASK-4242: a bot whose avatar is an emoji rang with BawtHub's logo.

const pixel = async (png: Buffer, x: number, y: number) =>
  [...await sharp(png).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];

test("an emoji's SVG becomes a PNG with the emoji inside its circle", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><path fill="#ff0000" d="M0 0h36v36H0z"/></svg>';
  const png = await avatarPng(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  assert.ok(png);
  const { format, width, height } = await sharp(png).metadata();
  assert.deepEqual([format, width, height], ["png", 384, 384]);
  assert.deepEqual(await pixel(png, 192, 192), [255, 0, 0]);
  assert.deepEqual(await pixel(png, 192, 40), [0x16, 0x23, 0x3f]);
});

test("a photo fills the picture; anything else is none", async () => {
  const webp = await sharp({ create: { width: 96, height: 60, channels: 3, background: "#00ff00" } }).webp({ lossless: true }).toBuffer();
  const png = await avatarPng(`data:image/webp;base64,${webp.toString("base64")}`);
  assert.ok(png);
  assert.deepEqual(await pixel(png, 2, 2), [0, 255, 0]);
  for (const value of [null, undefined, "", "⚙️", "https://example.test/a.png", "data:image/webp;base64,AAAA"]) {
    assert.equal(await avatarPng(value), null, String(value));
  }
});

test("a call or picture without a portrait carries the bot's own picture", () => {
  const body = { botId: "fixture", title: "Fixture", body: "hi", url: "/chat/fixture" };
  const icon = (extra: object) => (parseSend({ ...body, ...extra }) as { message: { icon?: string } }).message.icon;
  assert.equal(icon({ ring: true }), "/api/notifications/bot-picture?bot=fixture");
  assert.equal(icon({ image: "/api/x" }), "/api/notifications/bot-picture?bot=fixture");
  assert.equal(icon({ ring: true, icon: "/api/portrait" }), "/api/portrait");
  assert.equal(icon({}), undefined);
  assert.equal(icon({ ring: true, botId: "../x" }), undefined);
  assert.equal(botPicturePath(undefined), undefined);
});

test("someone who may not see a bot gets the answer a made-up bot gets", async (t) => {
  const avatar_render = `data:image/png;base64,${(await sharp({ create: { width: 8, height: 8, channels: 3, background: "#00ff00" } }).png().toBuffer()).toString("base64")}`;
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [
    { slug: "alpha", tags: ["coder"], avatar_render },
    ...["secret", "none", "all"].map((slug) => ({ slug, tags: ["private"], avatar_render })),
  ] }));
  const get = (role: "user" | "admin", bot: string) => {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "sample", email: null, via: "session", role });
      await next();
    });
    app.use("/api/*", hiddenBots());
    app.route("/", webPushRoutes);
    return app.request(`http://localhost${botPicturePath(bot)}`);
  };
  const shown = await get("user", "alpha");
  assert.deepEqual([shown.status, shown.headers.get("content-type")], [200, "image/png"]);
  assert.equal((await get("admin", "secret")).status, 200);
  for (const bot of ["secret", "none", "all", "made-up"]) {
    const reply = await get("user", bot);
    assert.equal(reply.status, 404);
    assert.deepEqual(await reply.json(), { error: `Bot '${bot}' not found` });
  }
});
