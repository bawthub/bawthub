import clsx from "clsx";
import type { CSSProperties, InputHTMLAttributes, Ref } from "react";

/**
 * TASK-4905: a box for a key, token or client secret, shown as dots.
 *
 * Never `type="password"`: password managers ignore autocomplete="off" there,
 * offer to save the key as the BawtHub login and can overwrite the real one.
 * Account passwords are the opposite case and keep `type="password"`.
 *
 * Bitwarden honors data-bwignore only if its user opted in, and treats a text box
 * whose id, name, hint or label says "password" ("App password") as a login. It
 * skips any box named "findanything" for both saving and filling, so the name is
 * fixed here and callers can word their labels freely.
 *
 * `data-secret-field` is what anything that copies the page looks for, since the
 * type no longer says the value is private (pageCapture/snapshot.ts).
 */
const CAN_MASK = typeof CSS === "undefined" || !CSS.supports || CSS.supports("-webkit-text-security", "disc");

export interface SecretFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "name" | "autoComplete" | "spellCheck"> {
  ref?: Ref<HTMLInputElement>;
}

export function SecretField({ className, style, ...props }: SecretFieldProps) {
  return (
    <input
      {...props}
      // A browser that can't draw dots over text still must not show the key.
      type={CAN_MASK ? "text" : "password"}
      name="findanything"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      data-secret-field=""
      data-bwignore="true"
      data-1p-ignore="true"
      data-lpignore="true"
      data-form-type="other"
      // Inline, so no missing stylesheet can ever show the key.
      style={{ ...style, WebkitTextSecurity: "disc" } as CSSProperties}
      className={clsx("placeholder:[-webkit-text-security:none]", className)}
    />
  );
}
