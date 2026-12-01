/** Per-pane retention leases. Completion must not evict a locked reader's
 * messages at the 200→150 store-decay boundary. Released on follow/unmount;
 * the next normal store update can decay again. No cross-pane unlocks. */
const readers = new Map<string, Set<object>>();
export function setLockedReader(botId: string | undefined, owner: object, locked: boolean) {
  if (!botId) return;
  if (locked) {
    const owners = readers.get(botId) ?? new Set<object>();
    owners.add(owner);
    readers.set(botId, owners);
  } else {
    const owners = readers.get(botId);
    owners?.delete(owner);
    if (!owners?.size) readers.delete(botId);
  }
}
export const hasLockedReader = (botId: string) => !!readers.get(botId)?.size;
