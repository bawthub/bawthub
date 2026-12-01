export default function AgentsLoading() {
  return (
    <div className="flex min-h-0 flex-col gap-3 p-4">
      <div className="animate-pulse rounded-xl border border-white/10 bg-white/5 p-4">
        <div className="h-5 w-48 rounded bg-white/10" />
        <div className="mt-2 h-3 w-72 rounded bg-white/5" />
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-20 animate-pulse rounded-lg border border-white/10 bg-white/5" />
        ))}
      </div>
    </div>
  );
}
