/** "Delete my account" (TASK-4766): what the server (server/routes/account-deletion.ts) and the screen share. */

import { create } from "zustand";

/** How the person proves it is them. `handle`: they type their own id. */
export type AccountDeletionConfirm = "password" | "passkey" | "handle";

/** What the install shows once they are gone. */
export type AccountDeletionNext = "setup" | "sign-in" | "choose" | "first-run";

export interface AccountDeletionState {
  id: string;
  confirm: AccountDeletionConfirm;
  /** Nobody else can run this server. */
  lastAdmin: boolean;
  /** Other people have a profile here. */
  others: boolean;
  /** The email, calendar and Google connections go too. */
  connections: boolean;
}

/** Set once this browser's person is deleted; DeletedAccountGate then replaces the whole app. */
export const useDeletedAccount = create<{ next: AccountDeletionNext | null }>(() => ({ next: null }));
