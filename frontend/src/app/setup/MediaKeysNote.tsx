const LINK = "text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300";

/**
 * Image and video generation run on the operator's own xAI or OpenAI API key
 * (TASK-3682). Without one, bots aren't offered the image tool and Studio
 * says which key a provider needs. The keys go in the provider cards above.
 */
export function MediaKeysNote() {
  return (
    <div className="max-w-2xl space-y-2 rounded-lg border border-white/10 bg-white/[0.02] px-4 py-3 text-body leading-6 text-white/70">
      <p className="font-medium text-white/85">Images and video <span className="font-normal text-white/45">(optional)</span></p>
      <p>
        Bots can make images, and Studio makes images and videos, with your own xAI or OpenAI API key.
        Without one, bots don’t offer to make images and Studio says which key it needs.
        Add a key on the xAI or OpenAI API card above, now or later in Settings → Models.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          <span className="font-medium text-white/85">xAI:</span> images and videos (Grok Imagine). Pay per use.{" "}
          <a href="https://console.x.ai/" target="_blank" rel="noopener noreferrer" className={LINK}>Get a key at console.x.ai</a>
        </li>
        <li>
          <span className="font-medium text-white/85">OpenAI API:</span> images. Pay per use, separate from a ChatGPT subscription.{" "}
          <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer" className={LINK}>Get a key at platform.openai.com</a>
        </li>
      </ul>
    </div>
  );
}
