-- Reference-install snapshot for scripts/sync-product-defaults.ts (TASK-2936).
-- Run with psql -At -v owner=<account id>; prints one JSON document. Reads only
-- the preference keys listed in src/lib/productDefaults.ts (a test keeps the
-- two lists equal) and the menu columns the generator can export.
select json_build_object(
  'account', (select json_object_agg(key, value) from "UserPreference" where "entityId" = :'owner' and key in (
    'chat-action-tile-order-v2', 'chat-inject-user-prefix', 'chat-navigation-mode',
    'chat-reasoning-dock-max-height-vh', 'chat-show-author-model', 'chat-show-timeline',
    'chat-tool-card-auto-density', 'chat-tool-card-density', 'chat-tool-wrap')),
  'global', (select json_object_agg(key, value) from "UserPreference" where "entityId" = '_global' and key in (
    'tool-chip-colors', 'tool-header-outline')),
  'favorites', (select value from "UserPreference" where "entityId" = :'owner' and key = 'nav_favorites'),
  'menus', (
    select json_object_agg(c."menuKey", json_build_object(
      'seenKeys', c."seenKeys",
      'items', (
        select json_agg(json_build_object(
          'id', i.id, 'menuKey', i."menuKey", 'parentId', i."parentId", 'kind', i.kind,
          'destinationKey', i."destinationKey", 'customId', i."customId", 'params', i.params,
          'label', i.label, 'icon', i.icon, 'emoji', i.emoji, 'tone', i.tone,
          'launcherStyle', i."launcherStyle", 'activePath', i."activePath", 'matchExact', i."matchExact",
          'layout', i.layout, 'wide', i.wide, 'hidden', i.hidden, 'sortOrder', i."sortOrder"
        ) order by i."sortOrder", i.id)
        from "NavMenuItem" i where i."menuKey" = c."menuKey")
    ))
    from "NavConfig" c
  )
);
