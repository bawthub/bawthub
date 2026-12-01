/** Retains old dev preview links, but never simulates a connection. */
import NextcloudTalkPanel from "./NextcloudTalkPanel";

export default function NextcloudTalkPreview() {
  return <div className="space-y-4">
    <aside role="status" className="rounded-xl border border-amber-200/30 bg-amber-300/10 p-4 text-body leading-relaxed text-amber-100">
      <strong>The earlier preview did not connect Nextcloud.</strong><br />
      Its simulated authorization has been removed. Below is the actual backend status; connecting requires approval on Nextcloud's own website.
    </aside>
    <NextcloudTalkPanel onChanged={noChange} />
  </div>;
}

async function noChange() {}
