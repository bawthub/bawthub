-- TASK-4745: the avatar viewer's default lights changed. Older saves copied every
-- default into the row, so without this they would keep the old lights.
--
-- Lights nobody changed: drop the copies, so the avatar follows the defaults.
-- Lights somebody changed: keep the whole look, writing in the old defaults it
-- relied on without saving. View angle, camera views and a changed ambient
-- level are kept either way.
WITH old AS (
  SELECT '{
    "environmentPreset": "city",
    "keyLightIntensity": 1.4, "keyLightPosition": [3, 6, 3], "keyLightColor": "#ffffff",
    "keyLightShadow": true, "keyLightShadowMapSize": 2048,
    "fillLightIntensity": 0.5, "fillLightPosition": [-2, 4, -1], "fillLightColor": "#a0c4ff",
    "faceLightIntensity": 1.1, "faceLightPosition": [0, 2.4, 5], "faceLightColor": "#fff6ec",
    "floorLightIntensity": 2.4, "floorLightPosition": [0, -4, 1.2], "floorLightColor": "#ffffff",
    "rimLightIntensity": 0.7, "rimLightPosition": [0, 1.3, 2], "rimLightColor": "#7fe8ff", "rimLightDistance": 8
  }'::jsonb AS lights
)
-- Everything is read from the row being updated, never a joined copy of it, so
-- a save that lands while this runs is kept.
UPDATE "AvatarSettings" s
SET "sceneSettings" = CASE
  WHEN EXISTS (
    SELECT 1 FROM jsonb_each(old.lights) e
    WHERE coalesce(s."sceneSettings"->e.key, e.value) <> e.value
  )
    THEN old.lights || '{"ambientIntensity": 0.5, "toneMapping": "film"}'::jsonb || s."sceneSettings"
  WHEN s."sceneSettings"->'ambientIntensity' = '0.5'::jsonb
    THEN s."sceneSettings" - ARRAY(SELECT jsonb_object_keys(old.lights)) - 'ambientIntensity'
  ELSE s."sceneSettings" - ARRAY(SELECT jsonb_object_keys(old.lights))
END
FROM old
WHERE jsonb_typeof(s."sceneSettings") = 'object' AND NOT s."sceneSettings" ? 'toneMapping';
