import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { TextGeometry } from "three/examples/jsm/geometries/TextGeometry.js";
import { Font, type FontData } from "three/examples/jsm/loaders/FontLoader.js";
import { pageFontFamily } from "@/lib/ui/emojiFont";
import outfitBold from "./outfitBold.json";
import { iconTexture } from "./placardIcon";
import { letterPose, type ReelPlace, reelPose } from "./reelMotion";

/**
 * TASK-5074: the 3D placard that names the bot. It is drawn after the avatar,
 * in the same canvas, as a scene of its own: its own camera, lights and
 * reflections, and no tone curve. So nothing here can move or relight her, and
 * her scene can't dull the placard's colours.
 */

const font = new Font(outfitBold as unknown as FontData);
const LETTER = 43;
const LETTER_GAP = 2.6;
/** The longest name, in placard units; the rest becomes "…". About 22 letters. */
const LONGEST = 560;
/** The placard's width beyond its letters: the coin, the gaps and the rim. */
const AROUND = 105;
const CAMERA_AWAY = 740;

const canDraw = (text: string) => [...text].every((c) => c === " " || c in outfitBold.glyphs);

// ─── Colours ─────────────────────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const PANEL = new THREE.Color(0x13265a);
/** How much brighter than the panel the bot's colour is at least. */
const CONTRAST = 3;
const luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * The one colour of the rim and the letters, and a darker one for the letters'
 * sides. It is the bot's own, as on its chat bubble; one too dark to read on the
 * panel is lightened just enough, in the same hue.
 */
export function placardColors(hex: string): { own: THREE.Color; side: THREE.Color } {
  const { h, s, l } = new THREE.Color(hex).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  const make = (sat: number, light: number) => new THREE.Color().setHSL(h, sat, light, THREE.SRGBColorSpace);
  let light = l;
  while (light < 1 && luminance(make(s, light)) + 0.05 < CONTRAST * (luminance(PANEL) + 0.05)) light += 0.01;
  return { own: make(s, light), side: make(s, clamp(light * 0.52, 0.2, 0.42)) };
}

// ─── The stage: one for each canvas, kept so a later switch starts at once ───

function makeStage(gl: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(10, 1, CAMERA_AWAY - 400, CAMERA_AWAY + 500);
  camera.position.z = CAMERA_AWAY;

  const pmrem = new THREE.PMREMGenerator(gl);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.62;
  room.dispose();
  pmrem.dispose();

  const light = (color: number, intensity: number, x: number, y: number, z: number) => {
    const l = new THREE.DirectionalLight(color, intensity);
    l.position.set(x, y, z);
    scene.add(l);
    return l;
  };
  light(0xfff8ef, 2.3, -150, 240, 400);
  light(0xa8ccff, 1.35, 0, -200, 50);
  const sweep = light(0xffffff, 1, 200, 250, 120);

  // Always see-through ones, so fading doesn't build a second shader for each.
  const metal = (metalness: number, roughness: number, envMapIntensity: number) =>
    new THREE.MeshStandardMaterial({ metalness, roughness, envMapIntensity, toneMapped: false, transparent: true });
  // The bot's colour shows as it is: it glows by itself and the lights only add
  // a shine. Lit like paint, it would turn paler and drift to another hue.
  const own = (roughness: number, envMapIntensity: number) => {
    const m = metal(0, roughness, envMapIntensity);
    m.color.set(0);
    return m;
  };
  const rim = own(0.3, 0.4), face = own(0.28, 0), side = own(0.36, 0.35);
  // All metal: a painted surface adds the lights' white to its own colour, which greys the navy.
  const enamel = metal(1, 0.78, 0.06);
  enamel.color.copy(PANEL);
  /** Marks what is in front first, so a fading placard doesn't show its own inside. */
  const depth = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  return { scene, camera, sweep, rim, enamel, side, face, depth };
}

const stages = new WeakMap<THREE.WebGLRenderer, ReturnType<typeof makeStage>>();
function stageFor(gl: THREE.WebGLRenderer) {
  let stage = stages.get(gl);
  if (!stage) stages.set(gl, stage = makeStage(gl));
  return stage;
}

// ─── The placard ─────────────────────────────────────────────────────────────

function panelGeometry(w: number, h: number, r: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape(), x = w / 2, y = h / 2;
  s.moveTo(r - x, -y);
  s.lineTo(x - r, -y);
  s.quadraticCurveTo(x, -y, x, r - y);
  s.lineTo(x, y - r);
  s.quadraticCurveTo(x, y, x - r, y);
  s.lineTo(r - x, y);
  s.quadraticCurveTo(-x, y, -x, y - r);
  s.lineTo(-x, r - y);
  s.quadraticCurveTo(-x, -y, r - x, -y);
  return new THREE.ExtrudeGeometry(s, { depth: 4, bevelThickness: 1.4, bevelSize: 1.45, bevelSegments: 4 });
}

interface Letters { objects: THREE.Object3D[]; length: number; dispose: () => void }

const SEGMENTS = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter() : null;
const characters = (text: string) => (SEGMENTS ? Array.from(SEGMENTS.segment(text), (s) => s.segment) : [...text]);

/** The longest start of `name` that `width` says fits, with "…" when something was left off. */
export function fitName(name: string, width: (text: string) => number): string {
  if (width(name) <= LONGEST) return name;
  const chars = characters(name);
  while (chars.length > 1 && width(`${chars.join("").trimEnd()}…`) > LONGEST) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/** Solid letters, one object each. */
function solidLetters(name: string, face: THREE.Material, side: THREE.Material): Letters {
  const advance = (c: string) => (outfitBold.glyphs[c as keyof typeof outfitBold.glyphs].ha * LETTER) / outfitBold.resolution;
  const text = fitName(name, (t) => [...t].reduce((sum, c) => sum + advance(c) + LETTER_GAP / 2, 0));
  const parts: { mesh: THREE.Mesh; x: number }[] = [];
  let x = 0, low = Infinity, high = -Infinity;
  for (const c of text) {
    if (c === " ") { x += advance(c); continue; }
    const geometry = new TextGeometry(c, {
      font, size: LETTER, depth: 7, curveSegments: 8, bevelEnabled: true, bevelThickness: 1.2, bevelSize: 0.85, bevelSegments: 3,
    });
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!, w = box.max.x - box.min.x;
    geometry.translate(-box.min.x - w / 2, 0, -3.5);
    low = Math.min(low, box.min.y);
    high = Math.max(high, box.max.y);
    parts.push({ mesh: new THREE.Mesh(geometry, [face, side]), x: x + w / 2 });
    x += w + LETTER_GAP;
  }
  // Each letter turns about the middle of the word's height.
  const middle = parts.length ? (low + high) / 2 : 0;
  for (const { mesh, x: at } of parts) {
    mesh.geometry.translate(0, -middle, 0);
    mesh.position.x = at;
  }
  return { objects: parts.map((p) => p.mesh), length: Math.max(0, x - LETTER_GAP), dispose: () => parts.forEach((p) => p.mesh.geometry.dispose()) };
}

const TILE_LAYERS = 6;

/** A name with letters the 3D font hasn't got (日本, Ελλάδα, an emoji): the page's font, cut out and stacked, as one piece. */
function cutOutName(name: string, face: THREE.Color, side: THREE.Color): Letters {
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d")!;
  const px = 3, type = `700 ${LETTER * 1.2 * px}px ${pageFontFamily()}`;
  g.font = type;
  const text = fitName(name, (t) => g.measureText(t).width / px);
  const m = g.measureText(text), pad = 4 * px;
  canvas.width = Math.ceil(m.width + 2 * pad);
  canvas.height = Math.ceil(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent + 2 * pad);
  const paint = (color: THREE.Color) => {
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.font = type;
    g.fillStyle = `#${color.getHexString()}`;
    g.fillText(text, pad, pad + m.actualBoundingBoxAscent);
    const copy = document.createElement("canvas");
    [copy.width, copy.height] = [canvas.width, canvas.height];
    copy.getContext("2d")!.drawImage(canvas, 0, 0);
    const map = new THREE.CanvasTexture(copy);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map, transparent: true, alphaTest: 0.35, toneMapped: false });
  };
  const front = paint(face), behind = paint(side);
  const w = canvas.width / px, h = Math.min(58, canvas.height / px), squeeze = h / (canvas.height / px);
  const geometry = new THREE.PlaneGeometry(w * squeeze, h);
  const tile = new THREE.Group();
  for (let i = 0; i < TILE_LAYERS; i++) {
    const layer = new THREE.Mesh(geometry, i === TILE_LAYERS - 1 ? front : behind);
    layer.position.z = -3.5 + (i * 8) / (TILE_LAYERS - 1);
    layer.userData.cutOut = true;
    tile.add(layer);
  }
  tile.position.x = (w * squeeze) / 2;
  return {
    objects: [tile], length: w * squeeze,
    dispose: () => { geometry.dispose(); for (const m of [front, behind]) { m.map!.dispose(); m.dispose(); } },
  };
}

export interface PlacardLook { name: string; color: string; avatar?: string | null; avatarRender?: string | null }

export interface Placard {
  /** Its width in its own units. */
  units: number;
  /** Draws it over what is on the canvas, `t` seconds into its show. `shown` is 0 when there is no room for it, 1 when there is. */
  draw: (t: number, still: boolean, view: ReelPlace & { width: number; height: number; shown: number }) => void;
  dispose: () => void;
}

/** Null when `signal` ended it first. */
export async function makePlacard(gl: THREE.WebGLRenderer, look: PlacardLook, signal: AbortSignal): Promise<Placard | null> {
  const icon = await iconTexture(look.avatar, look.avatarRender);
  if (signal.aborted) { icon.dispose(); return null; }
  const stage = stageFor(gl);
  const { rim, enamel, side, face, scene, camera, sweep } = stage;
  const colors = placardColors(look.color);
  rim.emissive.copy(colors.own);
  face.emissive.copy(colors.own);
  side.emissive.copy(colors.side);

  const root = new THREE.Group(), coin = new THREE.Group(), bar = new THREE.Group();
  root.add(coin, bar);
  const made: { dispose: () => void }[] = [icon];
  const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, z: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, 0, z);
    parent.add(mesh);
    made.push(geometry);
    return mesh;
  };

  const name = look.name.trim();
  const letters = canDraw(name) ? solidLetters(name, face, side) : cutOutName(name, colors.own, colors.side);
  made.push(letters);
  const { length } = letters, left = -(length + 106) / 2;
  for (const l of letters.objects) l.position.x += left + 91;
  root.add(...letters.objects);
  coin.position.x = left + 43;

  add(bar, panelGeometry(length + 62, 67, 15), rim, 20, -12);
  add(bar, panelGeometry(length + 59, 63, 13), enamel, 20, -8);
  const disk = (r: number, h: number) => new THREE.CylinderGeometry(r, r, h, 64).rotateX(Math.PI / 2);
  add(coin, disk(40, 12), rim, 0, 0);
  add(coin, disk(37, 14), enamel, 0, 0);
  const ring = new THREE.TorusGeometry(38, 1.75, 10, 64);
  const picture = new THREE.MeshBasicMaterial({ map: icon, transparent: true, toneMapped: false, depthWrite: false });
  made.push(picture);
  const shown = new THREE.PlaneGeometry(74, 74);
  // Both faces, so the coin isn't blank half way round.
  for (const z of [1, -1]) {
    add(coin, ring, rim, 0, 6 * z);
    const mesh = add(coin, shown, picture, 0, 9 * z);
    mesh.rotation.y = z > 0 ? 0 : Math.PI;
    mesh.userData.cutOut = true;
  }

  const cutOuts: THREE.Object3D[] = [];
  root.traverse((o) => { o.frustumCulled = false; if (o.userData.cutOut) cutOuts.push(o); });
  const fading = [rim, enamel, side, face, picture, ...new Set(cutOuts.map((o) => (o as THREE.Mesh).material as THREE.Material))];

  scene.add(root);
  const dispose = () => {
    root.removeFromParent();
    for (const m of made) m.dispose();
  };
  // Shaders are built before the show starts, not during it.
  await gl.compileAsync(scene, camera);
  if (signal.aborted) { dispose(); return null; }

  return {
    dispose,
    units: length + AROUND,
    draw(t, still, { width, height, scale, x, y, shown }) {
      camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / scale / 2 / CAMERA_AWAY));
      camera.aspect = width / height;
      // Moves the picture, not the camera, so it is seen square on wherever it sits.
      camera.setViewOffset(width, height, -x, height / 2 - y, width, height);

      const p = reelPose(t, still), away = 1 - p.go, alpha = p.alpha * shown;
      root.rotation.set(0.175 - 0.36 * away, -0.075 - 0.55 * away, -0.003);
      root.position.z = -190 * away;
      bar.rotation.x = 1.53 * away;
      bar.scale.x = 0.15 + 0.85 * p.go;
      coin.rotation.y = -5.84 * (1 - p.roll);
      coin.scale.setScalar(0.42 + 0.58 * p.roll);
      coin.position.z = 5 + 29 * p.lift;
      letters.objects.forEach((l, i) => {
        const { up, lift } = letterPose(t, i, letters.objects.length, still);
        l.visible = up > 0.001;
        l.scale.setScalar(Math.max(0.001, up));
        l.rotation.x = -2.1 * (1 - up);
        l.position.y = 3 - 13 * (1 - up);
        l.position.z = 7 + 17 * lift;
      });
      sweep.position.set(-380 + 820 * p.sweep, 75, 180);
      sweep.intensity = 0.45 + 2.1 * Math.sin(p.sweep * Math.PI);

      if (alpha <= 0) return;
      for (const m of fading) m.opacity = alpha;
      const autoClear = gl.autoClear;
      gl.autoClear = false;
      gl.clearDepth();
      if (alpha < 1) {
        for (const o of cutOuts) o.visible = false;
        scene.overrideMaterial = stage.depth;
        gl.render(scene, camera);
        scene.overrideMaterial = null;
        for (const o of cutOuts) o.visible = true;
      }
      gl.render(scene, camera);
      gl.autoClear = autoClear;
    },
  };
}
