/**
 * Whether the avatar view could open a file, read from its description alone.
 * The server runs this on every avatar it is sent; the page runs the same check
 * on the picked file before previewing it.
 */

/** Why a file can't be an avatar, worded for the user. */
export class AvatarFileError extends Error {}

const MB = 1024 * 1024;
export const MAX_AVATAR_BYTES = 100 * MB;
const MAX_DESCRIPTION_BYTES = 32 * MB;

const ASK_FOR_VRM = "Ask for a .vrm file; most avatar tools can export one.";

/** The bones three-vrm won't open a model without (its VRMRequiredHumanBoneName). */
const REQUIRED_BONES = [
  "hips", "spine", "head",
  ...["left", "right"].flatMap((side) => ["UpperLeg", "LowerLeg", "Foot", "UpperArm", "LowerArm", "Hand"].map((part) => side + part)),
];

/** The bytes to check; a browser's File or Blob is one. */
export interface AvatarBytes {
  size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

export interface CheckedAvatar {
  /** The title its maker gave it, or "". */
  title: string;
  /** `glb` is a plain 3D model with no VRM skeleton. */
  kind: "vrm" | "glb";
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** The names of the bones a VRM's description maps, in either version. */
function mappedBones(json: Json): Set<unknown> | null {
  const extensions = record(json.extensions);
  const nodes = list(json.nodes).length;
  const real = (node: unknown) => typeof node === "number" && node >= 0 && node < nodes;
  if (extensions.VRMC_vrm) {
    const bones = record(record(record(extensions.VRMC_vrm).humanoid).humanBones);
    return new Set(Object.keys(bones).filter((name) => real(record(bones[name]).node)));
  }
  if (extensions.VRM) {
    const bones = list(record(record(extensions.VRM).humanoid).humanBones).map(record);
    return new Set(bones.filter((bone) => real(bone.node)).map((bone) => bone.bone));
  }
  return null;
}

function makersTitle(json: Json): string {
  const { VRMC_vrm: one, VRM: zero } = record(json.extensions);
  const title = record(record(one).meta).name ?? record(record(zero).meta).title;
  return typeof title === "string" ? title : "";
}

/** Whether a scene is there to open and something in the file has a shape to draw. */
function hasShape(json: Json): boolean {
  const meshes = list(json.meshes).length;
  return list(json.scenes).length > 0 && list(json.nodes).some((node) => {
    const mesh = record(node).mesh;
    return typeof mesh === "number" && mesh >= 0 && mesh < meshes;
  });
}

export class AvatarTooLargeError extends AvatarFileError {
  constructor() { super(`That file is larger than ${MAX_AVATAR_BYTES / MB} MB, the most an avatar can be. Ask for a smaller export.`); }
}

async function readDescription(file: AvatarBytes): Promise<Json> {
  const head = new DataView(await file.slice(0, 20).arrayBuffer());
  const word = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => head.getUint8(at + i)));
  if (head.byteLength < 20 || word(0) !== "glTF") throw new AvatarFileError(`That file isn't a VRM avatar. ${ASK_FOR_VRM}`);
  const length = head.getUint32(12, true);
  if (head.getUint32(4, true) !== 2 || head.getUint32(8, true) !== file.size || word(16) !== "JSON"
    || length > MAX_DESCRIPTION_BYTES || 20 + length > file.size) {
    throw new AvatarFileError("That file is damaged or incomplete. Ask for it to be exported or sent again.");
  }
  try {
    return record(JSON.parse(new TextDecoder().decode(await file.slice(20, 20 + length).arrayBuffer())));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    throw new AvatarFileError("That file is damaged. Ask for it to be exported again.");
  }
}

/**
 * Resolves for a file the avatar view can open, else throws an AvatarFileError.
 * With `plainGlb`, a 3D model without a VRM skeleton is fine too.
 */
export async function checkAvatarFile(file: AvatarBytes, { plainGlb = false } = {}): Promise<CheckedAvatar> {
  if (file.size > MAX_AVATAR_BYTES) throw new AvatarTooLargeError();
  const json = await readDescription(file);

  const bones = mappedBones(json);
  if (!bones && !plainGlb) throw new AvatarFileError(`That file is a 3D model but not a VRM avatar. ${ASK_FOR_VRM}`);
  if (!bones && !hasShape(json)) throw new AvatarFileError("That 3D file has no model in it to show. Ask for it to be exported again.");
  const missing = bones ? REQUIRED_BONES.filter((bone) => !bones.has(bone)) : [];
  if (missing.length) {
    throw new AvatarFileError(`That VRM can't stand up: its skeleton has no ${missing.join(", ")}. It needs exporting again with a full humanoid skeleton.`);
  }
  const what = bones ? "VRM" : "3D model";
  // The viewer has no decoder for this one.
  if (list(json.extensionsUsed).includes("KHR_draco_mesh_compression")) {
    throw new AvatarFileError(`That ${what} uses Draco compression, which the avatar view can't open. Ask for it exported without compression.`);
  }
  // An avatar holds everything itself; a link would make every viewer fetch from somewhere else.
  const parts = [...list(json.buffers), ...list(json.images)].map((part) => record(part).uri);
  if (parts.some((uri) => uri !== undefined && !String(uri).startsWith("data:"))) {
    throw new AvatarFileError(`That ${what} keeps parts of itself in other files. Ask for it exported as one file.`);
  }
  return { title: makersTitle(json), kind: bones ? "vrm" : "glb" };
}

/** The check for a file picked on the avatar page, where a `.glb` may be a plain 3D model. */
export function checkPickedAvatar(file: AvatarBytes, filename: string): Promise<CheckedAvatar> {
  return checkAvatarFile(file, { plainGlb: /\.glb$/i.test(filename) });
}
