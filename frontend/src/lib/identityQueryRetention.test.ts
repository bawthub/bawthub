import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { fetchBots } from "./useBots";
import { fetchIdentityColorRecords } from "./useIdentityColors";
import { buildColorMap, getPalette } from "./botColorUtils";

for (const kind of ["bots", "colors"] as const) {
  for (const failure of ["http", "malformed"] as const) {
    test(`${kind}: ${failure} refresh retains the last good identity instead of painting gray`, async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const queryKey = [kind];
      const queryFn: () => Promise<unknown> = kind === "bots" ? fetchBots : fetchIdentityColorRecords;
      const initial = kind === "bots"
        ? { data: [{ slug: "fixture", name: "Fixture", color: "custom-pink" }] }
        : { colors: [{ richName: "custom-pink", label: "Pink", hex: "#ff1199", sortOrder: 0 }] };
      let fail = false;
      const fetchMock = mock.method(globalThis, "fetch", async () => !fail
        ? Response.json(initial)
        : failure === "http" ? new Response("Unavailable", { status: 502 }) : Response.json({ error: "bad envelope" }));
      try {
        const good = await client.fetchQuery({ queryKey, queryFn });
        fail = true;
        await assert.rejects(client.fetchQuery({ queryKey, queryFn }));
        assert.deepEqual(client.getQueryData(queryKey), good);
        assert.equal(client.getQueryState(queryKey)?.status, "error");
        if (kind === "colors") {
          const colors = client.getQueryData<Awaited<ReturnType<typeof fetchIdentityColorRecords>>>(queryKey)!;
          assert.equal(getPalette(buildColorMap(colors), "custom-pink").hex, "#ff1199");
        }
      } finally { fetchMock.mock.restore(); client.clear(); }
    });
  }
}

test("a valid empty roster or palette still replaces previous configuration", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => Response.json({ data: [], colors: [] }));
  try {
    assert.deepEqual(await fetchBots(), []);
    assert.deepEqual(await fetchIdentityColorRecords(), []);
  } finally { fetchMock.mock.restore(); }
});
