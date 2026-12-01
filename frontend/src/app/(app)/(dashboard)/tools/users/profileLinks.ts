const withTarget = (path: string, key: string, id: string) => `${path}?${new URLSearchParams({ [key]: id })}`;
export const usersEditorHref = (id: string) => withTarget("/users", "user", id);

/** Old Profiles links never mount an editor; they resolve the entity into its normal page. */
export function legacyProfileHref(search: URLSearchParams): string {
  const entityType = search.get("entity_type");
  const entityId = search.get("entity_id")?.trim();
  const bot = search.get("bot")?.trim() || (entityType === "bot" ? entityId : null);
  const user = search.get("user")?.trim() || (entityType === "user" ? entityId : null);
  if (bot) return withTarget("/bots", "bot", bot);
  if (user) return usersEditorHref(user);
  return "/settings/you";
}
