import * as THREE from "three";
import { Font, type FontData } from "three/examples/jsm/loaders/FontLoader.js";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";
import { TextGeometry } from "three/examples/jsm/geometries/TextGeometry.js";
import outfit from "./outfit-700.json";
import { nameRows, type Aside, type NameRow } from "./haloMotion";

export interface HaloBot {
  name: string;
  /** The bot's colour as #rrggbb. */
  color: string;
  avatar?: string | null;
  avatarRender?: string | null;
}

/** What the band is fitted to, in the halo's own units (pixels at size 1). */
export interface HaloFit {
  /** Half the head's width or depth, whichever is more. */
  head: number;
  /** Half the window's width, less a margin. */
  half: number;
}

const font = new Font(outfit as unknown as FontData);
const glyphs = outfit.glyphs as Record<string, { ha: number }>;
const drawable = (text: string) => [...text].every((ch) => glyphs[ch]);
const advance = (ch: string, size: number) => (glyphs[ch].ha * size) / 1000 + 0.5;

/** The font file's capitals are nearly as tall as its size; printed text is scaled to match. */
const CAPS = 0.98;
const PRINT = 1.35;
const FLAT_FONT = (px: number) => `700 ${px}px Outfit, system-ui, sans-serif`;
let ruler: CanvasRenderingContext2D | null = null;
function flatWidth(text: string, size: number): number {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = FLAT_FONT(100);
  return (ruler.measureText(text).width * size * PRINT) / 100;
}

/** Shades of the bot's colour. A grey bot stays grey. */
export function haloPalette(color: string) {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(color).getHSL(hsl, THREE.SRGBColorSpace);
  const tint = Math.min(1, hsl.s / 0.12);
  const c = (s: number, l: number) => new THREE.Color().setHSL(hsl.h, s * tint, l, THREE.SRGBColorSpace);
  return { accent: c(0.85, 0.66), rim: c(0.62, 0.56), body: c(0.5, 0.13), coin: c(0.55, 0.24), side: c(0.6, 0.4) };
}

const shiny = (color: THREE.ColorRepresentation, o: THREE.MeshPhysicalMaterialParameters = {}) =>
  new THREE.MeshPhysicalMaterial({ color, roughness: 0.35, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.25, transparent: true, ...o });

function part(g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], z = 0): THREE.Mesh {
  const o = new THREE.Mesh(g, m);
  o.position.z = z;
  return o;
}

/** A triangle pointing down with soft corners. */
function arrowShape(): THREE.Shape {
  const pts = [[-15, 8], [15, 8], [0, -11]].map(([x, y]) => new THREE.Vector2(x, y));
  const s = new THREE.Shape();
  pts.forEach((p, i) => {
    const a = pts[(i + 2) % 3].clone().sub(p).setLength(4).add(p);
    const b = pts[(i + 1) % 3].clone().sub(p).setLength(4).add(p);
    if (i === 0) s.moveTo(a.x, a.y);
    else s.lineTo(a.x, a.y);
    s.quadraticCurveTo(p.x, p.y, b.x, b.y);
  });
  s.closePath();
  return s;
}

/** The SVG text of a data: URL, or null when it isn't one. */
export function svgOf(url: string | null | undefined): string | null {
  const m = /^data:image\/svg\+xml([^,]*),([\s\S]*)$/i.exec(url ?? "");
  if (!m) return null;
  try {
    return /;base64/i.test(m[1]) ? new TextDecoder().decode(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))) : decodeURIComponent(m[2]);
  } catch {
    return null;
  }
}

/** The icon with each colour lifted a little off the last; null when it uses
 *  more than flat filled shapes, which can't be cut out this way. */
function raisedIcon(svg: string, size: number): THREE.Group | null {
  if (/url\(|<image|<text|<mask|<filter|stroke=/i.test(svg)) return null;
  const box = /viewBox=["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg)?.slice(1).map(Number);
  if (!box || !(box[2] > 0) || Math.abs(box[2] - box[3]) > 0.01) return null;
  const { paths } = new SVGLoader().parse(svg);
  if (!paths.length || paths.length > 120) return null;
  const unit = box[2] / 36;
  const lift = Math.min(0.55, 4.5 / paths.length);
  const g = new THREE.Group();
  paths.forEach((path, i) => {
    const style = (path.userData as { style?: { fill?: string; fillOpacity?: number; opacity?: number } } | undefined)?.style;
    if (style?.fill === "none") return;
    const shapes = SVGLoader.createShapes(path);
    if (!shapes.length) return;
    const m = shiny(path.color, { roughness: 0.5, clearcoat: 0.35 });
    m.userData.alpha = (style?.fillOpacity ?? 1) * (style?.opacity ?? 1);
    g.add(part(new THREE.ExtrudeGeometry(shapes, { depth: (1.1 + i * lift) * unit, bevelEnabled: false, curveSegments: 10 }), m));
  });
  if (!g.children.length) return null;
  const k = size / box[2];
  g.scale.set(k, -k, k);
  g.position.set(-size / 2 - box[0] * k, size / 2 + box[1] * k, 0);
  const wrap = new THREE.Group();
  wrap.add(g);
  return wrap;
}

const flatMaterial = (canvas: HTMLCanvasElement) => {
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false });
};

/** Only pictures this page serves itself, like BotAvatar. */
const selfHosted = (s: string | null | undefined): s is string => !!s && /^(data:|\/(?!\/))/.test(s);

/** A photo, a drawing that can't be raised, an emoji, a letter or, with none of
 *  those, the plain bot: whatever BotAvatar would show, printed on the coin. */
function printedPicture(bot: HaloBot, radius: number): THREE.Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const m = flatMaterial(canvas);
  const src = [bot.avatarRender, bot.avatar].find(selfHosted);
  ctx.textAlign = "center";
  ctx.fillStyle = "#fff";
  const glyph = bot.avatar?.trim();
  if (src) {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 256, h = img.naturalHeight || 256;
      // A drawing sits inside the coin; a photo fills it.
      const k = svgOf(src) ? (256 * 0.72) / Math.max(w, h) : 256 / Math.min(w, h);
      ctx.drawImage(img, 128 - (w * k) / 2, 128 - (h * k) / 2, w * k, h * k);
      m.map!.needsUpdate = true;
    };
    img.src = src;
  } else if (glyph && !/^https?:/.test(glyph)) {
    const text = /^[\x20-\xff]/.test(glyph) ? glyph[0].toUpperCase() : glyph;
    ctx.font = FLAT_FONT(150);
    const box = ctx.measureText(text);
    ctx.fillText(text, 128, 128 + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2);
  } else {
    // Lucide's "bot", the app's icon for a bot without a picture.
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.setTransform(7, 0, 0, 7, 44, 44);
    ctx.stroke(new Path2D("M12 8V4H8M6 8H18a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM2 14h2M20 14h2M15 13v2M9 13v2"));
  }
  return part(new THREE.CircleGeometry(radius, 48), m, 0.4);
}

export function disposeHalo(o: THREE.Object3D): void {
  o.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const m of [mesh.material].flat()) {
      (m as THREE.MeshBasicMaterial).map?.dispose();
      m.dispose();
    }
  });
  o.removeFromParent();
}

export function fadeHalo(o: THREE.Object3D, alpha: number): void {
  o.traverse((c) => {
    for (const m of [(c as THREE.Mesh).material ?? []].flat()) {
      m.opacity = alpha * ((m.userData.alpha as number | undefined) ?? 1);
      m.depthWrite = alpha > 0.5;
    }
  });
}

export interface HaloBody {
  group: THREE.Group;
  arrow: THREE.Group;
  /** Resting height of the arrow. */
  arrowY: number;
  /** Height of the arrow's point. */
  tip: number;
  /** The arrow would reach her eyes here, so it's put away. */
  tucked: boolean;
  /** Radius of the band. */
  r: number;
  /** Half the width of the picture and name together. */
  wide: number;
  /** Where it went to keep clear of a floating bar, and how far along it is (0-1). */
  aside: Aside | null;
  moved: number;
}

/** How far the band and its perspective reach, against its radius. */
const REACH = 1.2;

/** The band for one bot, fitted to a head and a window. */
export function buildHalo(bot: HaloBot, fit: HaloFit): HaloBody {
  const pal = haloPalette(bot.color);
  const group = new THREE.Group();
  // As wide as the head, but never so wide that fitting it in the window would shrink the name.
  const r = Math.min(Math.max(98, fit.head * 1.22 + 6), fit.half / REACH);
  const H = 32, coin = 22;

  /** Wrap flat geometry round the band. */
  const bend = (geo: THREE.BufferGeometry, x0: number, y0: number, z0: number) => {
    const a = geo.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) {
      const t = (a.getX(i) + x0) / r, z = r + a.getZ(i) + z0;
      a.setXYZ(i, Math.sin(t) * z, a.getY(i) + y0, Math.cos(t) * z);
    }
    geo.computeVertexNormals();
    return geo;
  };

  const edge = [[-5, -H / 2 + 2], [-3.5, -H / 2], [-1.25, -H / 2], [0, -H / 2 + 2], [0, H / 2 - 2], [-1.25, H / 2], [-3.5, H / 2], [-5, H / 2 - 2], [-5, -H / 2 + 2]];
  group.add(part(new THREE.LatheGeometry(edge.map(([x, y]) => new THREE.Vector2(r + x, y)), 160), shiny(pal.body, { roughness: 0.32, side: THREE.DoubleSide })));
  for (const y of [-H / 2, H / 2]) {
    const ring = part(new THREE.TorusGeometry(r - 1.5, 2.1, 12, 160).rotateX(Math.PI / 2), shiny(pal.accent, { emissive: pal.accent, emissiveIntensity: 0.55 }));
    ring.position.y = y;
    group.add(ring);
  }

  // Names in letters the font lacks are printed instead of raised.
  const name = bot.name.normalize("NFC");
  const raised = drawable(name);
  const width = raised ? (s: string, z: number) => [...s].reduce((a, ch) => a + advance(ch, z), 0) : flatWidth;
  const gap = coin * 2 + 7;
  // Text stays inside the part of the curve that faces you.
  const rows: NameRow[] = nameRows(name, 25, r * 1.45 - gap, width);
  const all = gap + Math.max(...rows.map((q) => width(q.text, q.size)));
  rows.forEach((q, i) => {
    let x = -all / 2 + gap;
    const mid = rows.length === 1 ? 0 : (0.5 - i) * q.size * 1.2;
    if (!raised) {
      const w = width(q.text, q.size), h = q.size * 1.8, px = 256 / h;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * px);
      canvas.height = 256;
      const ctx = canvas.getContext("2d")!;
      ctx.font = FLAT_FONT(q.size * PRINT * px);
      ctx.fillStyle = "#fff";
      ctx.textBaseline = "middle";
      ctx.fillText(q.text, 0, canvas.height / 2);
      group.add(part(bend(new THREE.PlaneGeometry(w, h, 24, 1), x + w / 2, mid, 1.2), flatMaterial(canvas)));
      return;
    }
    // White on the front, the bot's colour down the sides, so close letters stay apart.
    const ink = [shiny("#ffffff", { emissive: "#ffffff", emissiveIntensity: 0.6, roughness: 0.4 }), shiny(pal.side, { roughness: 0.5, clearcoat: 0 })];
    for (const ch of q.text) {
      if (ch !== " ") {
        const g = new TextGeometry(ch, { font, size: q.size, depth: 2.2, curveSegments: 6, bevelEnabled: true, bevelThickness: 0.5, bevelSize: 0.3, bevelSegments: 2 });
        group.add(part(bend(g, x, mid - (q.size * CAPS) / 2, 0.5), ink));
      }
      x += advance(ch, q.size);
    }
  });

  const a = (-all / 2 + coin) / r;
  const medal = new THREE.Group();
  medal.add(part(new THREE.CylinderGeometry(coin, coin, 5, 64).rotateX(Math.PI / 2), shiny(pal.rim, { metalness: 0.35, roughness: 0.28, clearcoat: 1 }), 3));
  medal.add(part(new THREE.CylinderGeometry(coin - 3, coin - 3, 5, 64).rotateX(Math.PI / 2), shiny(pal.coin, { roughness: 0.3 }), 4.4));
  const svg = svgOf(bot.avatarRender) ?? svgOf(bot.avatar);
  const face = new THREE.Group();
  face.add((svg && raisedIcon(svg, coin * 1.4)) || printedPicture(bot, coin - 3));
  face.position.z = 6.9;
  medal.add(face);
  medal.position.set(Math.sin(a) * r, 0, Math.cos(a) * r);
  medal.rotation.y = a;
  group.add(medal);

  const arrow = new THREE.Group();
  const arrowY = -H / 2 - 13;
  arrow.add(part(
    new THREE.ExtrudeGeometry(arrowShape(), { depth: 6, bevelEnabled: true, bevelThickness: 2, bevelSize: 2, bevelOffset: -2, bevelSegments: 4, curveSegments: 24 }),
    shiny(pal.accent, { emissive: pal.accent, emissiveIntensity: 0.4 }), -3,
  ));
  arrow.position.set(0, arrowY, r);
  group.add(arrow);
  return { group, arrow, arrowY, tip: arrowY - 11, tucked: false, r, wide: all / 2, aside: null, moved: 0 };
}
