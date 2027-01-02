import assert from "node:assert/strict";
import test from "node:test";
import { assetUrl, canDelete, deleteMedia, shareUrl, type MediaAsset } from "./api";
const asset: MediaAsset = { asset_id:"ma_test", kind:"image", filename:"test.png", mime_type:"image/webp", size_bytes:100,
  width:20, height:20, source:"chat_upload", owner_user_id:"operator", created_at:"2026-09-23", storage_key:null, public_url:null };
test("links use the public origin for sharing and same origin for browsing", () => {
  assert.equal(assetUrl(asset,"thumb"), "/api/chat/uploads/ma_test/thumb");
  assert.equal(assetUrl({...asset,kind:"file"},"thumb"), "/api/chat/uploads/ma_test");
  assert.equal(assetUrl(asset,"full"), "/api/chat/uploads/ma_test/full");
  assert.equal(assetUrl({...asset,kind:"file"},"full"), "/api/chat/uploads/ma_test");
  assert.equal(shareUrl(asset,"https://dev.test"), "https://dev.test/api/chat/uploads/ma_test");
  assert.equal(shareUrl({...asset,public_url:"https://public.test/file"},"https://dev.test"), "https://public.test/file");
  // No public origin configured: the backend sends a relative link.
  assert.equal(shareUrl({...asset,public_url:"/api/chat/uploads/ma_test"},"https://tenant.test:3000"),
    "https://tenant.test:3000/api/chat/uploads/ma_test");
});
test("delete UI preserves backend ownership semantics", () => {
  assert.ok(canDelete(asset,"operator"));
  assert.ok(!canDelete(asset,"someone-else"));
  assert.ok(canDelete({...asset, can_delete:true},"admin"));
  assert.ok(!canDelete({...asset, can_delete:true},"_anonymous"));
  assert.ok(canDelete({...asset,owner_user_id:null},"operator"));
  assert.ok(!canDelete({...asset,owner_user_id:null},"_anonymous"));
  assert.ok(!canDelete(asset,""));
});
test("delete uses the existing owner-scoped proxy and propagates errors", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url,"/api/chat/uploads?id=ma_test"); assert.equal(options?.method,"DELETE");
      assert.deepEqual([...new Headers(options?.headers)],[["x-bawthub-background","shown"],["x-entity-hint","operator"]]);
      return new Response(JSON.stringify({detail:"Storage unavailable"}),{status:503});
    };
    await assert.rejects(deleteMedia(asset,"operator"),/Storage unavailable/);
    globalThis.fetch = async () => new Response(null,{status:204});
    await deleteMedia(asset,"operator");
  } finally { globalThis.fetch = original; }
});
