"use client";

import { create } from "zustand";

/** The coordinator whose chat the open start page has beside it (no pin). The page sets it. */
export const useStartPane = create<{ bot: string | null }>()(() => ({ bot: null }));

export const isStartRoute = (pathname: string): boolean => pathname === "/start";
