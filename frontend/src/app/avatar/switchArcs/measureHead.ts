import * as THREE from "three";

export interface HeadSize {
  /** Middle of the head with its hair, ears and hat, in the head bone's space. */
  center: THREE.Vector3;
  /** Half its width, height and depth, in world units. */
  hw: number;
  hh: number;
  hd: number;
  /** Where the face can hang lowest as she tips her head, in the head bone's space. Empty when no part of her is a face. */
  chin: THREE.Vector3[];
}

/** Points this close above the head bone are still neck, metres. */
const NECK = 0.015;
const MAX_POINTS = 20000;
/** Which way is down for her head at each lean to look for the chin: up to 56 degrees each way. */
const LEANS = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5];
const DOWNS = LEANS.flatMap((x) => LEANS.map((z) => new THREE.Vector3(x, -1, z)));

function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  const m = (o as THREE.Mesh).material;
  return Array.isArray(m) ? m.some((x) => x.visible) : !!m?.visible;
}

/**
 * How big this avatar's head is right now, from the parts that ride on the head
 * bone and are showing: no setting per avatar, and a hat put on or taken off
 * counts. A raised hand or the way she is facing makes no difference.
 */
export function measureHead(model: THREE.Object3D, head: THREE.Object3D): HeadSize | null {
  model.updateWorldMatrix(true, true);
  const onHead = new Set<THREE.Object3D>();
  head.traverse((o) => onHead.add(o));
  const toHead = head.matrixWorld.clone().invert();

  const meshes: THREE.Mesh[] = [];
  // The bone's own axes can point anywhere; this turns them upright.
  const upright = new THREE.Quaternion();
  let turned = false;
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const skeleton = (mesh as THREE.SkinnedMesh).skeleton as THREE.Skeleton | undefined;
    const at = skeleton ? skeleton.bones.indexOf(head as THREE.Bone) : -1;
    if (!turned && at >= 0) {
      skeleton!.boneInverses[at].clone().invert().decompose(new THREE.Vector3(), upright, new THREE.Vector3());
      turned = true;
    }
    if ((skeleton || onHead.has(mesh)) && shown(mesh)) meshes.push(mesh);
  });

  const scale = head.getWorldScale(new THREE.Vector3());
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  const chin = DOWNS.map(() => ({ far: -Infinity, at: new THREE.Vector3() }));
  const neck = NECK / (scale.y || 1);
  const upRight = new THREE.Matrix4().makeRotationFromQuaternion(upright);
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute("position");
    if (!pos) continue;
    const skinned = mesh as THREE.SkinnedMesh;
    const index = skinned.skeleton ? mesh.geometry.getAttribute("skinIndex") : undefined;
    const weight = mesh.geometry.getAttribute("skinWeight");
    // Each point moves with the one bone that holds it most.
    const moves = index && weight
      ? skinned.skeleton.bones.map((b, i) => (b && onHead.has(b)
        ? upRight.clone().multiply(toHead).multiply(b.matrixWorld).multiply(skinned.skeleton.boneInverses[i]).multiply(skinned.bindMatrix)
        : null))
      : null;
    if (moves && !moves.some(Boolean)) continue;
    const rigid = moves ? null : upRight.clone().multiply(toHead).multiply(mesh.matrixWorld);
    if (!moves && !onHead.has(mesh)) continue;
    // Only a face has expressions, and hair hangs from bones of its own.
    const face = moves && mesh.morphTargetInfluences?.length ? skinned.skeleton.bones.indexOf(head as THREE.Bone) : -1;
    const step = Math.max(3, Math.ceil(pos.count / MAX_POINTS));
    for (let i = 0; i < pos.count; i += step) {
      let m = rigid, bone = -1;
      if (moves) {
        let most = 0;
        for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, most)) most = k;
        bone = index!.getComponent(i, most);
        m = moves[bone];
      }
      if (!m) continue;
      p.fromBufferAttribute(pos, i).applyMatrix4(m);
      if (p.y > neck) box.expandByPoint(p);
      if (face >= 0 && bone === face) DOWNS.forEach((down, d) => {
        const far = p.dot(down);
        if (far > chin[d].far) { chin[d].far = far; chin[d].at.copy(p); }
      });
    }
  }
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3()).multiply(scale).multiplyScalar(0.5);
  const toBone = upright.invert();
  return {
    center: box.getCenter(new THREE.Vector3()).applyQuaternion(toBone), hw: size.x, hh: size.y, hd: size.z,
    chin: chin.filter((c) => c.far > -Infinity).map((c) => c.at.applyQuaternion(toBone)),
  };
}

/** A model without a head bone: about where a standing figure's head is. */
export function guessHead(model: THREE.Object3D): HeadSize | null {
  const box = new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) return null;
  const tall = box.max.y - box.min.y;
  const center = box.getCenter(new THREE.Vector3());
  center.y = box.max.y - tall * 0.075;
  return { center, hw: tall * 0.06, hh: tall * 0.075, hd: tall * 0.07, chin: [] };
}
