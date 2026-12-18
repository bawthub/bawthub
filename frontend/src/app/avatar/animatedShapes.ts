import { VRMExpressionMorphTargetBind, type VRMExpressionManager } from "@pixiv/three-vrm";
import type { Mesh } from "three";

// The expression manager clears its bound indices before blending each frame.
// A raw shape (e.g. Eyes-Blink) need not have the expression's name (blink).
// Treat an explicit slider as a floor, leaving stronger blinks/speech intact.
export function animatedShapes(manager: VRMExpressionManager, meshes: Map<string, Mesh>, overrides: Record<string, number>) {
  const slots: { weights: number[]; index: number; value: number }[] = [];
  for (const [key, value] of Object.entries(overrides)) {
    const [source, name] = key.split("::");
    const mesh = meshes.get(source);
    const index = mesh?.morphTargetDictionary?.[name];
    if (!mesh || index === undefined || !value || manager.getExpression(name)) continue;
    for (const expression of manager.expressions) {
      for (const bind of expression.binds) {
        if (!(bind instanceof VRMExpressionMorphTargetBind) || bind.index !== index || !bind.primitives.includes(mesh)) continue;
        for (const piece of bind.primitives) {
          const weights = piece.morphTargetInfluences;
          if (weights && piece.morphTargetDictionary?.[name] === index) slots.push({ weights, index, value });
        }
      }
    }
  }
  return () => {
    for (const { weights, index, value } of slots) weights[index] = Math.max(weights[index], value);
  };
}
