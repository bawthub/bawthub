-- Reference-install snapshot for scripts/sync-product-defaults.ts (TASK-2936).
-- Run with psql -At -v owner=<account id>; prints one JSON document. Reads only
-- the preference keys listed in src/lib/productDefaults.ts (a test keeps the
-- two lists equal).
select json_build_object(
  'account', (select json_object_agg(key, value) from "UserPreference" where "entityId" = :'owner' and key in (
    'chat-action-tile-order-v2', 'chat-inject-user-prefix', 'chat-navigation-mode',
    'chat-show-author-model', 'chat-show-timeline',
    'chat-tool-card-auto-density', 'chat-tool-card-density', 'chat-tool-wrap')),
  'global', (select json_object_agg(key, value) from "UserPreference" where "entityId" = '_global' and key in (
    'tool-chip-colors', 'tool-header-outline'))
);
