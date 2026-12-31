import { CopyLine } from "@/lib/ui/CopyLine";
import AddressServiceNote from "./AddressServiceNote";
import { PHONE_ACCESS_COMMAND } from "../updates/updatesView";

/** How to give this install the https address phones need. */
export default function PhoneAccessSetup() {
  return (
    <div>
      <p className="mb-1 text-caption text-white/60">
        For phone access on the same network, run this in a terminal on the BawtHub computer. On Windows, open
        BawtHub&apos;s Linux terminal first (<code className="whitespace-nowrap font-mono">wsl -d BawtHub</code>). Once
        setup succeeds, the new address appears here.
      </p>
      <p className="mb-1 text-caption text-white/60"><AddressServiceNote /></p>
      <CopyLine command={PHONE_ACCESS_COMMAND} />
    </div>
  );
}
