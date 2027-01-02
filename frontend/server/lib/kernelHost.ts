import { release } from "node:os";
import type { ComputerHost } from "@/lib/computerAccess";

/** Containers on Windows run on WSL's kernel, which says so. Used when llm-bawt can't name the computer. */
export const kernelHost: ComputerHost | null = /microsoft/i.test(release()) ? { system: "windows", computer: null, account: null } : null;
