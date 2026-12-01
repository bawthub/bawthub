function formatSettingLabel(key: string): string {
  return key
    .replace(/^(memory|summarization|history)_/, "")
    .replace(/_/g, " ");
}

function formatSettingValue(key: string, value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value === null || value === undefined) return "-";
  if (typeof value === "number") {
    if (key.includes("seconds")) {
      if (value >= 3600) return `${(value / 3600).toFixed(1).replace(/\.0$/, "")}h`;
      if (value >= 60) return `${(value / 60).toFixed(0)}m`;
      return `${value}s`;
    }
    if (key.includes("percent")) return `${value}%`;
    if (key.includes("relevance") || key.includes("similarity")) return value.toFixed(2);
    return String(value);
  }
  return String(value);
}

function SettingRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 py-[3px]">
      <span className="text-caption text-white/50 capitalize">{label}</span>
      <span className="text-caption text-white/85 font-mono tabular-nums">{value}</span>
    </div>
  );
}

export function SettingsGroup({ title, entries }: { title: string; entries: Array<{ key: string; value: unknown }> }) {
  if (entries.length === 0) return null;
  return (
    <div>
      <p className="text-caption uppercase tracking-[0.14em] text-white/35 mb-1">{title}</p>
      {entries.map(({ key, value }) => (
        <SettingRow key={key} label={formatSettingLabel(key)} value={formatSettingValue(key, value)} />
      ))}
    </div>
  );
}
