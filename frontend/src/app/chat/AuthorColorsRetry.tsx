export default function AuthorColorsRetry({ retries }: { retries: (() => unknown)[] }) {
  if (!retries.length) return null;
  return (
    <div role="status" className="px-3 py-1 text-caption text-muted-foreground">
      Some chat colors couldn’t load. {" "}
      <button type="button" className="underline" onClick={() => retries.forEach(retry => retry())}>
        Retry
      </button>
    </div>
  );
}
