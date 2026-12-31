// The bare Media address, old and new: it opens the page used last with the link's ?query and #hash (TASK-4968).
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { redirect } from "@/app/routeRedirects";
import { legacyRedirectTarget } from "@/lib/navigation/catalog";
import { useAppStore } from "@/lib/useAppStore";
import StudioEntry from "./StudioEntry";
import { useStudioPreferences } from "./_lib/useStudioPreferences";

const legacyPage = redirect(({ pathname, search, hash }) => legacyRedirectTarget(pathname, search, hash));
function Shown() {
  const { pathname, search, hash } = useLocation();
  return <>{pathname + search + hash}</>;
}

async function open(address: string) {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="studio" {...legacyPage} />
        <Route path="media">
          <Route index element={<StudioEntry />} />
          <Route path=":mode" element={<Shown />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  ));
  const shown = host.textContent;
  await act(async () => root.unmount());
  return shown;
}

for (const mode of ["image", "video"] as const) {
  test(`/studio and /media open ${mode} when it was used last, with the query and fragment`, async () => {
    useStudioPreferences.getState().setLastMode(useAppStore.getState().selectedUser, mode);
    for (const from of ["/studio", "/media"]) {
      assert.equal(await open(from), `/media/${mode}`);
      assert.equal(await open(`${from}?open=pg_1&pgItem=check#preview`), `/media/${mode}?open=pg_1&pgItem=check#preview`, from);
    }
  });
}
