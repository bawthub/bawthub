// SKUNKWORKS EXPERIMENT — not production code
// Exposes the R3F scene + bone references to window for live browser inspection
import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import * as THREE from "three";

declare global {
  interface Window {
    __SCENE__: THREE.Scene;
    __BONES__: Record<string, THREE.Bone>;
    __BONE_TREE__: Record<string, string[]>;
    __GET_BONE__: (name: string) => THREE.Bone | undefined;
    __POSE__: (poses: Record<string, { rx?: number; ry?: number; rz?: number }>) => void;
    __RESET_POSE__: () => void;
    __DUMP_BONES__: () => void;
  }
}

export default function SceneExposer() {
  const { scene } = useThree();

  useEffect(() => {
    if (!scene) return;

    const bones: Record<string, THREE.Bone> = {};
    const boneTree: Record<string, string[]> = {};
    const restPoses: Record<string, THREE.Euler> = {};

    scene.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone;
        bones[bone.name] = bone;
        const parentName = bone.parent && (bone.parent as THREE.Bone).isBone
          ? bone.parent.name
          : "(root)";
        if (!boneTree[parentName]) boneTree[parentName] = [];
        boneTree[parentName].push(bone.name);
        restPoses[bone.name] = bone.rotation.clone();
      }
    });

    window.__SCENE__ = scene;
    window.__BONES__ = bones;
    window.__BONE_TREE__ = boneTree;

    window.__GET_BONE__ = (name: string) => bones[name];

    // Set pose: { "Head": { rx: 0.1, ry: 0.2 }, "Neck": { rz: 0.05 } }
    window.__POSE__ = (poses) => {
      for (const [boneName, rot] of Object.entries(poses)) {
        const bone = bones[boneName];
        if (!bone) {
          console.warn(`[SceneExposer] Bone not found: ${boneName}`);
          continue;
        }
        if (rot.rx !== undefined) bone.rotation.x = rot.rx;
        if (rot.ry !== undefined) bone.rotation.y = rot.ry;
        if (rot.rz !== undefined) bone.rotation.z = rot.rz;
      }
    };

    window.__RESET_POSE__ = () => {
      for (const [name, rest] of Object.entries(restPoses)) {
        const bone = bones[name];
        if (bone) bone.rotation.copy(rest);
      }
    };

    window.__DUMP_BONES__ = () => {
      const printTree = (parent: string, indent: number) => {
        const children = boneTree[parent] || [];
        for (const child of children) {
          const bone = bones[child];
          const r = bone.rotation;
          console.log(
            `${"  ".repeat(indent)}${child} (rot: ${r.x.toFixed(3)}, ${r.y.toFixed(3)}, ${r.z.toFixed(3)})`
          );
          printTree(child, indent + 1);
        }
      };
      console.log("=== BONE HIERARCHY ===");
      printTree("(root)", 0);
    };

    console.log(
      `[SceneExposer] Exposed ${Object.keys(bones).length} bones. Try: __DUMP_BONES__(), __POSE__({Head:{ry:0.3}}), __RESET_POSE__()`
    );
  }, [scene]);

  return null;
}
