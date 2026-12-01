/**
 * Unraid containers: GET/PATCH/DELETE from Prisma, POST sync from Unraid GraphQL.
 * Split from docker-unraid.ts (TASK-1169); registered in its original order.
 */

import type { Hono } from "hono";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { ConnectionUnavailable } from "../lib/connections";
import type { AppEnv } from "../lib/env";
import {
  UNRAID_NOT_CONFIGURED,
  resolveUnraidConfig,
  type UnraidConfig,
} from "../lib/unraidConfig";
import {
  runUnraidQuery,
} from "../lib/unraidGraphql";
import {
  normalizeState,
  normalizeContainerName,
  loadIconFetcher,
} from "./docker-unraid-shared";

// ═══════════════════════════════════════════════════════════════════════
// UNRAID CONTAINERS — GET/PATCH/DELETE/POST
// ═══════════════════════════════════════════════════════════════════════

// -- Unraid-specific helpers --

type UnraidPort = {
  publicPort?: number | null;
  privatePort?: number | null;
  type?: string | null;
  ip?: string | null;
};

type UnraidContainerPayload = {
  id: string;
  names?: string[] | null;
  image?: string | null;
  state?: string | null;
  status?: string | null;
  labels?: Record<string, string> | null;
  networkSettings?: unknown;
  autoStart?: boolean | null;
  ports?: UnraidPort[] | null;
};

function isUsableIp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const ip = value.trim();
  if (!ip) return false;
  if (ip === "0.0.0.0" || ip === "::") return false;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
}

function resolveContainerIp(networkSettings: unknown, lanOnly = false): string | null {
  if (!networkSettings || typeof networkSettings !== "object")
    return null;
  const networks = (
    networkSettings as { Networks?: Record<string, unknown> }
  ).Networks;
  if (!networks || typeof networks !== "object") return null;

  const entries = Object.entries(networks).filter(
    ([, value]) => typeof value === "object" && value !== null,
  );
  // Unraid's br0 (including VLANs) is LAN-attached; arbitrary Docker
  // bridges may have container IPs that are unreachable from the browser.
  const isLanNetwork = (name: string) => /^br0(?:\.|$)/.test(name);
  const lanEntries = entries.filter(([name]) => isLanNetwork(name));
  const prioritized = lanOnly ? lanEntries : [
    ...lanEntries,
    ...entries.filter(
      ([name]) =>
        name !== "bridge" &&
        name !== "host" &&
        !isLanNetwork(name),
    ),
  ];

  for (const [, settings] of prioritized) {
    const raw = settings as {
      IPAddress?: unknown;
      IPAMConfig?: { IPv4Address?: unknown } | null;
    };
    if (isUsableIp(raw.IPAMConfig?.IPv4Address))
      return raw.IPAMConfig!.IPv4Address;
    if (isUsableIp(raw.IPAddress)) return raw.IPAddress;
  }

  return null;
}

function resolveWebUiUrlFromLabels(
  labels: Record<string, string> | null | undefined,
  ports: UnraidPort[] | null | undefined,
  networkSettings: unknown,
  unraidUrl: string,
): string | null {
  const template = (() => {
    if (!labels) return "";
    const direct = labels["net.unraid.docker.webui"];
    if (typeof direct === "string" && direct.trim())
      return direct.trim();
    const found = Object.entries(labels).find(
      ([key, value]) =>
        key.trim().toLowerCase() === "net.unraid.docker.webui" &&
        typeof value === "string" &&
        value.trim().length > 0,
    );
    return typeof found?.[1] === "string" ? found[1].trim() : "";
  })();

  if (!template) return null;

  const lanIp = resolveContainerIp(networkSettings, true);
  const containerIp = lanIp || resolveContainerIp(networkSettings);
  const unraidHost = (() => {
    try {
      return new URL(unraidUrl).hostname;
    } catch {
      return "";
    }
  })();
  const useContainerIp = Boolean(lanIp || (!unraidHost && containerIp));
  const portKey = useContainerIp ? "privatePort" : "publicPort";
  const firstPort = ports?.find(
    (port) => typeof port[portKey] === "number",
  )?.[portKey];

  let resolved = template.replace(
    /\[IP\]/g,
    lanIp || unraidHost || containerIp || "localhost",
  );
  resolved = resolved.replace(
    /\[PORT:(\d+)\]/g,
    (_match, portToken) => {
      const privatePort = Number(portToken);
      if (!Number.isFinite(privatePort)) return String(portToken);
      if (useContainerIp) return String(privatePort);
      const mapped = ports?.find(
        (port) => port.privatePort === privatePort,
      )?.publicPort;
      return typeof mapped === "number"
        ? String(mapped)
        : String(privatePort);
    },
  );
  resolved = resolved.replace(
    /\[PORT\]/g,
    firstPort ? String(firstPort) : "",
  );
  return resolved.trim() || null;
}

async function fetchUnraidContainers(
  config: UnraidConfig,
): Promise<UnraidContainerPayload[]> {
  if (!config.apiKey) {
    throw new Error(UNRAID_NOT_CONFIGURED);
  }

  const response = await runUnraidQuery(config, "containersSync");
  const payload = response.payload as {
    errors?: Array<{ message?: string }>;
    error?: string;
    data?: { docker?: { containers?: unknown } };
  } | null;
  if (!response.ok) {
    const gqlError =
      Array.isArray(payload?.errors) && payload.errors.length > 0
        ? payload.errors[0]?.message
        : null;
    throw new Error(
      gqlError ||
        payload?.error ||
        "Unraid API returned non-200 response",
    );
  }
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
    throw new Error(
      payload.errors[0]?.message || "Unraid GraphQL query failed",
    );
  }

  const rawContainers = payload?.data?.docker?.containers;
  return Array.isArray(rawContainers) ? rawContainers : [];
}

export function registerUnraidContainerRoutes(app: Hono<AppEnv>): void {
  // -- GET /api/unraid/containers --
  app.get("/api/unraid/containers", async (c) => {
    try {
      const data = await prisma.unraidContainer.findMany({
        where: { visible: true, source: "unraid" },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      });
      return c.json({ data });
    } catch (error) {
      console.error("Failed to load Unraid containers:", error);
      return c.json({ error: "Failed to load containers" }, 500);
    }
  });

  // -- PATCH /api/unraid/containers --

  app.patch("/api/unraid/containers", async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return c.json({ error: "Expected a JSON object" }, 400);
      }
      const containerId =
        typeof body?.containerId === "string" ? body.containerId : "";

      if (!containerId) {
        return c.json({ error: "containerId is required" }, 400);
      }

      const updated = await prisma.unraidContainer.update({
        where: { containerId },
        data: {
          ...(typeof body.name === "string"
            ? { name: body.name.trim() || body.name }
            : {}),
          ...(typeof body.customUrl === "string" ||
          body.customUrl === null
            ? { customUrl: body.customUrl }
            : {}),
          ...(typeof body.customIconUrl === "string" ||
          body.customIconUrl === null
            ? { customIconUrl: body.customIconUrl }
            : {}),
          ...(typeof body.visible === "boolean"
            ? { visible: body.visible }
            : {}),
          ...(typeof body.sortOrder === "number"
            ? { sortOrder: body.sortOrder }
            : {}),
          ...(typeof body.groupId === "string" ||
          body.groupId === null
            ? { groupId: body.groupId }
            : {}),
        },
      });

      return c.json({ data: updated });
    } catch (error) {
      console.error("Failed to update Unraid container:", error);
      return c.json({ error: "Failed to update container" }, 500);
    }
  });

  // -- DELETE /api/unraid/containers --

  app.delete("/api/unraid/containers", async (c) => {
    try {
      const containerId = c.req.query("containerId");
      if (!containerId) {
        return c.json({ error: "containerId is required" }, 400);
      }

      await prisma.unraidContainer.delete({
        where: { containerId },
      });
      return c.json({ ok: true });
    } catch (error) {
      console.error("Failed to delete Unraid container:", error);
      return c.json({ error: "Failed to delete container" }, 500);
    }
  });

  // -- POST /api/unraid/containers (sync from Unraid GraphQL) --

  app.post("/api/unraid/containers", async (c) => {
    try {
      const now = new Date();
      const config = await resolveUnraidConfig();
      const remoteContainers = await fetchUnraidContainers(config);
      const existing = await prisma.unraidContainer.findMany({
        where: { source: "unraid" },
        orderBy: [{ sortOrder: "asc" }],
      });
      const existingByContainerId = new Map(
        existing.map((item) => [item.containerId, item]),
      );
      // With several old rows for one name+image, carry settings from the
      // latest incarnation: a row not yet REMOVED first, then the newest by
      // creation (then last edit, then id). Display sortOrder says nothing
      // about age, and the other rows are deleted below (TASK-2211).
      const isLaterIncarnation = (
        a: (typeof existing)[number],
        b: (typeof existing)[number],
      ): boolean => {
        const aLive = a.state !== "REMOVED";
        const bLive = b.state !== "REMOVED";
        if (aLive !== bLive) return aLive;
        const created = a.createdAt.getTime() - b.createdAt.getTime();
        if (created !== 0) return created > 0;
        const updated = a.updatedAt.getTime() - b.updatedAt.getTime();
        if (updated !== 0) return updated > 0;
        return a.id > b.id;
      };
      const existingByNameImage = new Map<string, (typeof existing)[number]>();
      for (const item of existing) {
        const key = `${normalizeContainerName(item.name).toLowerCase()}::${(item.image || "").toLowerCase()}`;
        const held = existingByNameImage.get(key);
        if (!held || isLaterIncarnation(item, held)) {
          existingByNameImage.set(key, item);
        }
      }

      const currentMaxSort = existing.reduce(
        (max, item) => Math.max(max, item.sortOrder),
        0,
      );
      let nextSortOrder = currentMaxSort + 1;

      type UnraidPrepared = {
        container: UnraidContainerPayload;
        existingContainer: (typeof existing)[number] | undefined;
        legacyContainer: (typeof existing)[number] | null;
        defaultName: string;
        defaultNameRaw: string;
        image: string;
        iconUrl: string | null;
        webUiUrl: string | null;
        effectiveCustomIcon: string | null;
      };

      const prepared: UnraidPrepared[] = remoteContainers.map(
        (container) => {
          const existingContainer = existingByContainerId.get(
            container.id,
          );
          const defaultNameRaw =
            Array.isArray(container.names) && container.names.length > 0
              ? container.names[0]
              : container.id;
          const defaultName = normalizeContainerName(defaultNameRaw);
          const image = container.image || "unknown";
          const nameImageKey = `${defaultName.toLowerCase()}::${image.toLowerCase()}`;
          const legacyContainer = existingContainer
            ? null
            : existingByNameImage.get(nameImageKey) || null;
          const iconUrl =
            container.labels?.["net.unraid.docker.icon"] || null;
          const webUiUrl = resolveWebUiUrlFromLabels(
            container.labels,
            container.ports,
            container.networkSettings,
            config.url,
          );
          const effectiveCustomIcon =
            existingContainer?.customIconUrl ??
            legacyContainer?.customIconUrl ??
            null;
          return {
            container,
            existingContainer,
            legacyContainer,
            defaultName,
            defaultNameRaw,
            image,
            iconUrl,
            webUiUrl,
            effectiveCustomIcon,
          };
        },
      );

      // Localize + optimize every icon to a local blob
      const iconMod = await loadIconFetcher();
      if (iconMod) {
        await Promise.all(
          prepared.map(async (p) => {
            if (p.effectiveCustomIcon) return;
            let fetched: string | null = null;
            if (p.iconUrl)
              fetched = await iconMod.fetchAndStoreIconFromUrl(p.iconUrl);
            if (!fetched)
              fetched = await iconMod.fetchAndStoreContainerIcon(
                p.image,
              );
            if (fetched) p.effectiveCustomIcon = fetched;
          }),
        );
      }

      for (const p of prepared) {
        const {
          container,
          existingContainer,
          legacyContainer,
          defaultName,
          defaultNameRaw,
          image,
          iconUrl,
          webUiUrl,
          effectiveCustomIcon,
        } = p;
        const preserveExistingName =
          Boolean(
            (existingContainer || legacyContainer)?.name,
          ) &&
          (existingContainer || legacyContainer)!.name !==
            defaultNameRaw &&
          (existingContainer || legacyContainer)!.name !==
            defaultName;
        const restoredGroupId =
          existingContainer?.groupId ??
          legacyContainer?.groupId ??
          null;

        await prisma.unraidContainer.upsert({
          where: { containerId: container.id },
          create: {
            containerId: container.id,
            name:
              preserveExistingName &&
              (existingContainer || legacyContainer)?.name
                ? (existingContainer || legacyContainer)!.name
                : defaultName,
            image,
            state: normalizeState(container.state),
            status: container.status || "",
            source: "unraid",
            webUiUrl,
            customUrl: legacyContainer?.customUrl ?? null,
            iconUrl,
            customIconUrl: effectiveCustomIcon,
            autoStart: Boolean(container.autoStart),
            visible: legacyContainer?.visible ?? true,
            sortOrder:
              typeof legacyContainer?.sortOrder === "number"
                ? legacyContainer.sortOrder
                : nextSortOrder++,
            groupId: restoredGroupId,
            ports: Array.isArray(container.ports)
              ? container.ports
              : [],
            lanIpPorts: Prisma.JsonNull,
            lastSyncedAt: now,
          },
          update: {
            name: preserveExistingName
              ? (existingContainer || legacyContainer)!.name
              : defaultName,
            image: image || existingContainer?.image || "unknown",
            state: normalizeState(container.state),
            status: container.status || "",
            webUiUrl,
            iconUrl,
            ...(existingContainer?.customIconUrl
              ? {}
              : effectiveCustomIcon
                ? { customIconUrl: effectiveCustomIcon }
                : {}),
            autoStart: Boolean(container.autoStart),
            ...(existingContainer?.groupId
              ? {}
              : restoredGroupId
                ? { groupId: restoredGroupId }
                : {}),
            ports: Array.isArray(container.ports)
              ? container.ports
              : [],
            lanIpPorts: Prisma.JsonNull,
            lastSyncedAt: now,
          },
        });
      }

      const remoteIds = remoteContainers.map(
        (container) => container.id,
      );

      // A recreated container (new id, same name and image) took its old
      // row's settings above. Its old rows, and stale copies left by earlier
      // syncs, would otherwise stay listed as REMOVED beside it (TASK-2211).
      // Keyed by stored name so a user-renamed container matches too.
      const remoteIdSet = new Set(remoteIds);
      const nameImageKey = (item: { name: string; image: string | null }) =>
        `${normalizeContainerName(item.name).toLowerCase()}::${(item.image || "").toLowerCase()}`;
      const synced = await prisma.unraidContainer.findMany({
        where: { source: "unraid" },
      });
      const liveKeys = new Set(
        synced
          .filter((item) => remoteIdSet.has(item.containerId))
          .map(nameImageKey),
      );
      const replacedIds = synced
        .filter(
          (item) =>
            !remoteIdSet.has(item.containerId) &&
            liveKeys.has(nameImageKey(item)),
        )
        .map((item) => item.containerId);
      if (replacedIds.length > 0) {
        await prisma.unraidContainer.deleteMany({
          where: { source: "unraid", containerId: { in: replacedIds } },
        });
      }

      await prisma.unraidContainer.updateMany({
        where: {
          source: "unraid",
          containerId: {
            notIn: remoteIds.length > 0 ? remoteIds : ["__none__"],
          },
        },
        data: {
          state: "REMOVED",
          status: "Container not found on Unraid",
          lastSyncedAt: now,
        },
      });

      const containers = await prisma.unraidContainer.findMany({
        where: { visible: true, source: "unraid" },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      });

      return c.json({
        ok: true,
        syncedAt: now.toISOString(),
        count: containers.length,
        containers,
      });
    } catch (error) {
      console.error("Failed to sync Unraid containers:", error);
      const message =
        error instanceof Error
          ? error.message
          : "Failed to sync containers";
      return c.json(
        { error: message },
        error instanceof ConnectionUnavailable ? 503 : 500,
      );
    }
  });
}
