import assert from "node:assert/strict";
import test from "node:test";
import { useAppActionStore } from "@/app/appActions/appActionStore";
import { availablePages } from "@/lib/installCapabilities";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";
import { resolveMainMenu } from "@/lib/navigation/main";
import { buildLocationIndex, createLocationsProvider, searchLocations } from "./LocationsProvider";

const payload = () => structuredClone(DEFAULT_NAVIGATION_PAYLOAD);

test("live catalog keywords find TTS; unresolved parameter templates never become links", () => {
  const index = buildLocationIndex(payload());
  assert.ok(searchLocations(index, "speech", 20).results.some((item) => item.href === "/voice/voices"));
  assert.ok(index.every((item) => !item.href.includes(":bot")));
  assert.equal(new Set(index.map((item) => item.href)).size, index.length);
});

test("ops-style queries find Approvals", () => {
  const index = buildLocationIndex(payload());
  for (const query of ["ops", "ops jobs", "jobs", "operations"]) {
    const hrefs = searchLocations(index, query, 20).results.map((item) => item.href);
    assert.ok(hrefs.includes("/ops/approvals"), `${query} should find Approvals`);
  }
});

test("Usage and Limits are found by their names, their old names and what they show", () => {
  const index = buildLocationIndex(payload());
  const find = (query: string) => searchLocations(index, query, 20).results;
  for (const [query, href] of [["retro", "/tasks/usage"], ["weekly retro", "/tasks/usage"], ["cost", "/tasks/usage"],
    ["quota", "/ops/limits"], ["quotas", "/ops/limits"]]) {
    assert.ok(find(query).some((item) => item.href === href), `${query} should find ${href}`);
  }
  assert.equal(find("usage")[0]?.href, "/tasks/usage");
  assert.equal(find("limits")[0]?.href, "/ops/limits");
});

test("Limits opens its popup from Search, ahead of the page with the same name", async () => {
  const provider = createLocationsProvider(payload());
  const find = async (query: string) => (await provider.search(query, { signal: new AbortController().signal, limit: 50 })).results;
  const [popup, page] = await find("limits");
  assert.equal(page?.href, "/ops/limits");
  popup!.onSelect!();
  assert.ok(useAppActionStore.getState().surfaces.limits);
  useAppActionStore.getState().close("limits");
  assert.ok((await find("credit")).some((item) => item.id === "action:limits"));
  assert.ok(!(await find("next active")).some((item) => item.onSelect), "an action for one page isn't offered everywhere");
  assert.ok((await find("")).every((item) => !item.onSelect), "suggestions are pages");
});

test("custom menu labels, nested context and catalog names remain searchable without duplicate links", () => {
  const nav = payload();
  nav.main.items = [{ id: "tools", target: { kind: "DESTINATION", destinationKey: "tools" }, label: "Workshop", children: [
    { id: "voice", target: { kind: "DESTINATION", destinationKey: "voice.voices" }, label: "Speech Lab" },
  ] }];
  const index = buildLocationIndex(nav);
  assert.equal(searchLocations(index, "speech lab", 10).results[0]?.href, "/voice/voices");
  assert.ok(searchLocations(index, "Workshop speech", 20).results.some((item) => item.href === "/voice/voices"));
  assert.equal(searchLocations(index, "TTS", 20).results.filter((item) => item.href === "/voice/voices").length, 1);
});

test("configured bot targets resolve encoded params without enumerating unrelated bots", () => {
  const nav = payload();
  nav.main.items.push({ id: "specific", label: "Engineering chat", target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: "sample bot" } } });
  assert.equal(searchLocations(buildLocationIndex(nav), "Engineering", 10).results[0]?.href, "/chat/sample%20bot");
});

test("favorites lead empty suggestions and preserve query/hash; alias paths deduplicate", () => {
  const nav = payload();
  nav.favorites = [
    { id: "one", target: { kind: "PATH", path: "/ops/services" }, label: "My containers" },
    { id: "two", target: { kind: "DESTINATION", destinationKey: "ops.approvals", search: "?tab=rules", hash: "#test" }, label: "Rules" },
  ];
  const index = buildLocationIndex(nav);
  const suggestions = searchLocations(index, "", 2).results;
  assert.ok(suggestions.every((entry) => entry.favorite));
  assert.ok(index.some((entry) => entry.href === "/ops/approvals?tab=rules#test"));
  assert.equal(index.filter((entry) => entry.href === "/ops/services").length, 1);
});

test("hidden placements are skipped but ordinary catalog pages remain discoverable", () => {
  const nav = payload();
  nav.main.items = [{ id: "hidden", label: "Secret placement", hidden: true, target: { kind: "PATH", path: "/not-in-catalog" }, children: [{ id: "child", target: { kind: "PATH", path: "/hidden-child" } }] }];
  const index = buildLocationIndex(nav);
  assert.ok(!index.some((item) => item.href === "/not-in-catalog" || item.href === "/hidden-child"));
  assert.ok(index.some((item) => item.href === "/voice/voices"));
});

test("external links are marked; unsafe custom destinations never enter the index", () => {
  const nav = payload();
  for (const [id, url] of [["good", "https://example.com/docs"], ["bad", "javascript:alert(1)"], ["credentials", "https://user:pass@example.com"]]) {
    nav.customDestinations.push({ id, kind: "EXTERNAL", label: id, description: "External service", url, path: null, icon: "lucide:Link", emoji: "🔗", tone: "slate", launcherStyle: "slate" });
  }
  const index = buildLocationIndex(nav);
  assert.equal(index.find((item) => item.title === "good")?.location?.external, true);
  assert.ok(!index.some((item) => ["bad", "credentials"].includes(item.title)));
});

test("custom internal aliases deduplicate against canonical catalog destinations", () => {
  const nav = payload();
  nav.customDestinations.push({ id: "containers", kind: "INTERNAL", label: "Container console", description: "Legacy shortcut", path: "/ops/services", url: null, icon: "lucide:Link", emoji: "🔗", tone: "slate", launcherStyle: "slate" });
  const index = buildLocationIndex(nav);
  assert.equal(index.filter((item) => item.href === "/ops/services").length, 1);
  assert.equal(searchLocations(index, "Container console", 10).results[0]?.href, "/ops/services");
});

test("fresh payload changes index, exact titles rank above broad keyword hits, limits disclose totals", () => {
  const nav = payload();
  nav.catalog.push({ ...nav.catalog[0], key: "new-page", path: "/new-page", label: "Speech", title: "Speech", keywords: ["audition"] });
  const result = searchLocations(buildLocationIndex(nav), "speech", 1);
  assert.equal(result.results[0]?.href, "/new-page");
  assert.ok(result.totalCount > 1);
  assert.ok(!searchLocations(buildLocationIndex(payload()), "audition", 10).results.length);
});

test("navigation sections are independently discoverable and deep-link to the correct tab", () => {
  const index = buildLocationIndex(payload());
  for (const query of ["short", "shortcuts", "keyboard", "hotkeys"]) {
    const results = searchLocations(index, query, 10).results;
    assert.equal(results[0]?.title, "Shortcuts");
    assert.equal(results[0]?.href, "/settings/navigation?view=shortcuts");
    assert.equal(results[0]?.location?.icon, "lucide:Keyboard");
    assert.ok(!results.some((entry) => entry.href.endsWith("?view=favorites")));
  }
  assert.equal(searchLocations(index, "Favorites", 10).results[0]?.href, "/settings/navigation?view=favorites");
});

test("section search is generic catalog metadata, not special-cased navigation URLs", () => {
  const nav = payload();
  nav.catalog = nav.catalog.map((entry) => entry.key === "voice.voices" ? {
    ...entry, sections: [{ id: "audition", label: "Audition", description: "Compare voice samples", search: "?view=audition", keywords: ["samplelab"], icon: "lucide:Volume2" }],
  } : entry);
  assert.equal(searchLocations(buildLocationIndex(nav), "samplelab", 10).results[0]?.href, "/voice/voices?view=audition");
});

test("provider ignores content time/match filters and honors abort", async () => {
  const provider = createLocationsProvider(payload());
  const controller = new AbortController();
  const result = await provider.search("speech", { signal: controller.signal, limit: 10, since: Number.MAX_SAFE_INTEGER, matchMode: "fts", sortBy: "oldest" });
  assert.ok(result.results.length);
  controller.abort();
  await assert.rejects(provider.search("speech", { signal: controller.signal, limit: 10 }), { name: "AbortError" });
});

test("a page the install lacks the feature for is in no menu or search result, however it is linked", () => {
  const nav = payload();
  nav.favorites = [
    { id: "path", target: { kind: "PATH", path: "/settings/name-service" } },
    { id: "page", target: { kind: "DESTINATION", destinationKey: "voice.voices" } },
  ];
  const gated = ["/voice/voices", "/voice/voices/mixer", "/ops/services", "/ops/bug-reports", "/settings/name-service"];
  const hrefs = () => buildLocationIndex(nav).map((item) => item.href);
  assert.ok(gated.every((href) => hrefs().includes(href)));
  const before = hrefs();
  nav.catalog = availablePages(nav.catalog, { voice: false, ops: false, nameService: false, bugReports: false });
  assert.deepEqual(before.filter((href) => !hrefs().includes(href)).sort(), [...gated].sort());
  const menu = JSON.stringify(resolveMainMenu(nav));
  assert.ok(gated.every((href) => !menu.includes(`"${href}"`)));
});
