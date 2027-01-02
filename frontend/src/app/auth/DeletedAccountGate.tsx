import { useEffect, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDeletedAccount, type AccountDeletionNext } from "@/lib/accountDeletion";
import { showSignInScreen } from "@/lib/auth/autoSignIn";
import { forgetSignedInData } from "@/lib/auth/signInState";
import { clearLastKnown } from "@/lib/lastKnown";
import { dropDeviceSubscription } from "@/lib/notifications/webPush";
import { clearSelection } from "@/lib/selectedUser";
import { AuthScreen, SECONDARY } from "./SignInScreens";

/**
 * What a person sees once their account is deleted (TASK-4766). It sits
 * outside the sign-in gates and takes the app's place, so the app's own
 * requests, all refused by now, can't swap it for a sign-in screen unread.
 */

const DONE: Record<AccountDeletionNext, { text: string; button: string }> = {
  setup: { text: "A setup code is required to create a new owner.", button: "Set up this server again" },
  "sign-in": { text: "Everyone else here can carry on as before.", button: "Sign in" },
  choose: { text: "Everyone else here can carry on as before.", button: "Choose who you are" },
  "first-run": { text: "Nobody is left on this server.", button: "Set up this server" },
};

export default function DeletedAccountGate({ children }: { children: ReactNode }) {
  const next = useDeletedAccount((state) => state.next);
  return next ? <DeletedAccountScreen next={next} /> : <>{children}</>;
}

function DeletedAccountScreen({ next }: { next: AccountDeletionNext }) {
  const queryClient = useQueryClient();
  // Nothing of theirs stays on this browser, whether or not the button is pressed.
  useEffect(() => {
    clearSelection();
    clearLastKnown();
    showSignInScreen();
    forgetSignedInData(queryClient);
    dropDeviceSubscription().catch(() => { /* The server already stopped sending. */ });
  }, [queryClient]);

  return (
    <AuthScreen announce title="Your account is deleted" description={DONE[next].text}>
      <button
        type="button"
        className={SECONDARY}
        onClick={() => {
          // The page they deleted it from is nobody's now.
          window.history.replaceState(null, "", "/");
          useDeletedAccount.setState({ next: null });
        }}
      >
        {DONE[next].button}
      </button>
    </AuthScreen>
  );
}
