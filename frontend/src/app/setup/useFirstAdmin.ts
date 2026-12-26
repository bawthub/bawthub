import { useEffect, useState } from "react";
import { isAuthenticatedSession, selectUserById } from "@/lib/selectedUser";
import { createInitialAdmin } from "./api";
import { detectFirstRun, hasInitialAdmin } from "./firstRun";

/** Who already exists on this install, and creating its first administrator. */
export function useFirstAdmin() {
  const [adminId, setAdminId] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminCreated, setAdminCreated] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [installChecked, setInstallChecked] = useState(false);
  const [installAttempt, setInstallAttempt] = useState(0);
  const [knownUserCount, setKnownUserCount] = useState<number | null>(null);
  const [knownBotCount, setKnownBotCount] = useState<number | null>(null);
  const adminReady = hasInitialAdmin(adminCreated, knownUserCount);

  // Revisiting /setup on a configured tenant must not create a second admin.
  // A failed count lookup never bypasses the fresh-tenant admin gate.
  useEffect(() => {
    let active = true;
    void detectFirstRun().then(({ snapshot }) => {
      if (active) {
        setKnownUserCount(snapshot.userCount);
        setKnownBotCount(snapshot.botCount);
        setInstallChecked(true);
      }
    });
    return () => { active = false; };
  }, [installAttempt]);

  /** Looks at the install again after it didn't answer. */
  function recheckInstall() {
    setInstallChecked(false);
    setInstallAttempt((attempt) => attempt + 1);
  }

  async function saveInitialAdmin() {
    setAdminSaving(true);
    setAdminError(null);
    try {
      await createInitialAdmin({ entityId: adminId, displayName: adminName, email: adminEmail });
      // Act as the new admin through the same live validator as the gate, so
      // the remaining setup calls carry a real subject (TASK-1337). Signed-in
      // sessions keep their authenticated actor.
      const normalizedId = adminId.trim().toLowerCase();
      if (!(await selectUserById(normalizedId)) && !isAuthenticatedSession()) {
        throw new Error("Administrator saved, but it isn't listed yet. Try again.");
      }
      setAdminCreated(true);
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : "Administrator setup failed");
    } finally {
      setAdminSaving(false);
    }
  }

  return {
    adminId, setAdminId, adminName, setAdminName, adminEmail, setAdminEmail,
    adminSaving, adminError, adminReady, saveInitialAdmin,
    installChecked, recheckInstall, knownUserCount, knownBotCount, setKnownBotCount,
  };
}

export type FirstAdmin = ReturnType<typeof useFirstAdmin>;
