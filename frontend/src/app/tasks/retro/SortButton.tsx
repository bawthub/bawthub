import { nextSort, type Sort } from "./weeklyRetroRows";

/** A column's name, which sorts its table. `sorted` is the class of the column in use. */
export function SortButton<K extends string>({ metric, label, sort, onSort, sorted }: {
  metric: K; label: string; sort: Sort<K> | null; onSort: (next: Sort<K>) => void; sorted: string;
}) {
  const order = sort?.metric === metric ? sort.descending ? "descending" : "ascending" : null;
  return <button type="button" className={order ? sorted : undefined} aria-label={`Sort by ${label}${order ? `, ${order}` : ""}`}
    onClick={() => onSort(nextSort(sort, metric))}>{order && (order === "descending" ? "↓ " : "↑ ")}{label}</button>;
}
