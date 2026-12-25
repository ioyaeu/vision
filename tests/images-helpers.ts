// Images de synthèse pour les essais de préparation : aucune donnée réelle n'est lue.
import sharp from "sharp";

export interface Shape {
  /** Centre, largeur et hauteur en pixels ; `angle` en degrés autour du centre. */
  cx: number; cy: number; w: number; h: number; value: number; angle?: number;
  /** Bruit propre à la forme (amplitude en niveaux), le reste de la scène restant net. */
  noise?: number;
}

export interface Scene { width: number; height: number; background: number; shapes: Shape[]; noise?: number; }

export interface Box { x: number; y: number; width: number; height: number; }

// Générateur déterministe : les essais ne dépendent pas du hasard.
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function grey(scene: Scene): Buffer {
  const { width, height } = scene;
  const data = Buffer.alloc(width * height, scene.background);
  const grain = generator(7);
  for (const shape of scene.shapes) {
    const angle = ((shape.angle ?? 0) * Math.PI) / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const frame = bounds(shape);
    const x0 = Math.max(0, Math.floor(frame.x)), x1 = Math.min(width, Math.ceil(frame.x + frame.width));
    const y0 = Math.max(0, Math.floor(frame.y)), y1 = Math.min(height, Math.ceil(frame.y + frame.height));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - shape.cx, dy = y + 0.5 - shape.cy;
        const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
        if (Math.abs(u) > shape.w / 2 || Math.abs(v) > shape.h / 2) continue;
        const value = shape.noise ? shape.value + (grain() - 0.5) * 2 * shape.noise : shape.value;
        data[y * width + x] = Math.max(0, Math.min(255, Math.round(value)));
      }
    }
  }
  if (scene.noise) {
    const random = generator(42);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.max(0, Math.min(255, Math.round(data[i]! + (random() - 0.5) * 2 * scene.noise)));
    }
  }
  return data;
}

export function png(scene: Scene): Promise<Buffer> {
  return sharp(grey(scene), { raw: { width: scene.width, height: scene.height, channels: 1 } })
    .png({ compressionLevel: 1 }).toBuffer();
}

/** Rectangle englobant d'une forme, en pixels. */
function bounds(shape: Shape): Box {
  const angle = ((shape.angle ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const width = shape.w * cos + shape.h * sin, height = shape.w * sin + shape.h * cos;
  return { x: shape.cx - width / 2, y: shape.cy - height / 2, width, height };
}

/** Rectangle englobant d'une forme, en fractions de la scène. */
export function fractions(scene: Scene, shape: Shape): Box {
  const frame = bounds(shape);
  return { x: frame.x / scene.width, y: frame.y / scene.height, width: frame.width / scene.width, height: frame.height / scene.height };
}

/** Lignes sombres imitant un bloc de texte au milieu d'une feuille. */
export function textLines(sheet: Shape, value = 70): Shape[] {
  const lines: Shape[] = [];
  const step = sheet.h / 30;
  for (let i = -10; i <= 10; i++) {
    lines.push({ cx: sheet.cx, cy: sheet.cy + i * step, w: sheet.w * 0.7, h: step * 0.3, value, angle: sheet.angle });
  }
  return lines;
}

/** Quatre quadrants de couleurs franches : rouge, vert en haut ; bleu, jaune en bas. */
export const QUADRANTS = { topLeft: [255, 0, 0], topRight: [0, 255, 0], bottomLeft: [0, 0, 255], bottomRight: [255, 255, 0] } as const;

export function quadrants(width: number, height: number): ReturnType<typeof sharp> {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const top = y < height / 2, left = x < width / 2;
      const colour = top ? (left ? QUADRANTS.topLeft : QUADRANTS.topRight) : (left ? QUADRANTS.bottomLeft : QUADRANTS.bottomRight);
      data.set(colour, (y * width + x) * 3);
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

/** Couleur d'un pixel désigné en fractions de l'image. */
export async function pixel(image: Buffer, fx: number, fy: number): Promise<number[]> {
  const { data, info } = await sharp(image).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const x = Math.min(info.width - 1, Math.floor(fx * info.width)), y = Math.min(info.height - 1, Math.floor(fy * info.height));
  const offset = (y * info.width + x) * info.channels;
  return [data[offset]!, data[offset + 1]!, data[offset + 2]!];
}

export function near(actual: number[], expected: readonly number[], tolerance = 40): boolean {
  return actual.every((value, index) => Math.abs(value - expected[index]!) <= tolerance);
}
