import assert from "node:assert/strict";
import test from "node:test";
import { Mesh } from "three";
import { VRMExpressionManager, VRMExpression, VRMExpressionMorphTargetBind } from "@pixiv/three-vrm";
import { animatedShapes } from "./animatedShapes";

test("raw slider remains a floor through expression blending and reset releases it", () => {
  const manager = new VRMExpressionManager();
  const primitives = [new Mesh(), new Mesh()];
  for (const m of primitives) {
    m.morphTargetDictionary = { Close: 0 };
    m.morphTargetInfluences = [0];
  }
  const expression = new VRMExpression("blink");
  expression.addBind(new VRMExpressionMorphTargetBind({ primitives, index: 0, weight: 1 }));
  manager.registerExpression(expression);
  const meshes = new Map([["Face_1", primitives[0]], ["Face_2", primitives[1]]]);
  const apply = animatedShapes(manager, meshes, { "Face_1::Close": 0.4 });
  for (const value of [0, 1, 0]) {
    manager.setValue("blink", value);
    manager.update();
    apply();
    for (const mesh of primitives) assert.equal(mesh.morphTargetInfluences![0], Math.max(value, 0.4));
  }
  manager.update();
  animatedShapes(manager, meshes, {})();
  for (const mesh of primitives) assert.equal(mesh.morphTargetInfluences![0], 0);
});
