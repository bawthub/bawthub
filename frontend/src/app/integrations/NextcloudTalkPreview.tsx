/** Retains old dev preview links, but never simulates a connection. */
import NextcloudTalkPanel from "./NextcloudTalkPanel";
import { Notice } from "@/lib/ui/Notice";

export default function NextcloudTalkPreview() {
  return <div className="space-y-4">
    <Notice tone="warning">
      <strong>The earlier preview did not connect Nextcloud.</strong><br />
      Its simulated authorization has been removed. Below is the actual backend status; connecting requires approval on Nextcloud's own website.
    </Notice>
    <NextcloudTalkPanel onChanged={noChange} />
  </div>;
}

async function noChange() {}
