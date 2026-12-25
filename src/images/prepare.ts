// Préparation d'une image avant affichage ou envoi au modèle. La préparation est une donnée
// (rotation, cadre, taille maximale) : l'image d'origine n'est jamais modifiée.
import { ImageError, SHARP_LIMITS, assertBuffer, assertPixelLimit, loadSharp, unreadable } from "./sharp.ts";

export type Rotation = 0 | 90 | 180 | 270;

/** Rectangle en fractions de l'image (0 à 1), origine en haut à gauche. */
export interface Box { x: number; y: number; width: number; height: number; }

export interface Preparation {
  /** Quart de tour dans le sens des aiguilles d'une montre, après l'orientation EXIF. */
  rotation?: Rotation;
  /** Cadre gardé, en fractions de l'image déjà tournée. */
  crop?: Box | null;
  /** Grand côté maximal en pixels ; l'image n'est jamais agrandie. */
  maxSize?: number | null;
}

export interface PreparedImage { bytes: Buffer; mime: string; width: number; height: number; }

const ROTATIONS: readonly unknown[] = [0, 90, 180, 270];
const MIMES: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
// Tolérance sur les bornes : une somme de fractions peut dépasser 1 d'un arrondi.
const EPSILON = 1e-9;

export function assertRotation(rotation: unknown): asserts rotation is Rotation {
  if (!ROTATIONS.includes(rotation)) {
    throw new ImageError("invalid", "La rotation doit valoir 0, 90, 180 ou 270.");
  }
}

export function assertBox(box: unknown): asserts box is Box {
  const candidate = box as Partial<Box> | null;
  const values = typeof candidate === "object" && candidate !== null
    ? [candidate.x, candidate.y, candidate.width, candidate.height]
    : [];
  if (values.length !== 4 || !values.every((value) => typeof value === "number" && Number.isFinite(value))) {
    throw new ImageError("invalid", "Le cadre doit donner x, y, width et height en nombres.");
  }
  const [x, y, width, height] = values as [number, number, number, number];
  if (x < 0 || y < 0 || x + width > 1 + EPSILON || y + height > 1 + EPSILON) {
    throw new ImageError("invalid", "Le cadre sort de l'image : ses fractions doivent rester entre 0 et 1.");
  }
  if (width <= 0 || height <= 0) throw new ImageError("invalid", "Le cadre est vide.");
}

function validate(preparation: unknown): Required<Preparation> {
  if (preparation === undefined || preparation === null) return { rotation: 0, crop: null, maxSize: null };
  if (typeof preparation !== "object") throw new ImageError("invalid", "La préparation doit être un objet.");
  const { rotation = 0, crop = null, maxSize = null } = preparation as Preparation;
  assertRotation(rotation);
  if (crop !== null) assertBox(crop);
  if (maxSize !== null && (!Number.isInteger(maxSize) || maxSize < 1)) {
    throw new ImageError("invalid", "La taille maximale doit être un nombre entier de pixels, au moins 1.");
  }
  const whole = crop !== null && crop.x === 0 && crop.y === 0 && crop.width >= 1 - EPSILON && crop.height >= 1 - EPSILON;
  return { rotation, crop: whole ? null : crop, maxSize };
}

/**
 * Applique, dans l'ordre : l'orientation EXIF, la rotation, le cadre, la taille maximale.
 * Sans rien à faire, les octets d'origine sont rendus tels quels (le même objet), avec les
 * dimensions de l'image telle qu'elle s'affiche. Le format est gardé pour PNG, JPEG et WebP ;
 * tout autre format lisible sort en PNG.
 */
export async function prepare(image: Buffer, preparation?: Preparation | null): Promise<PreparedImage> {
  assertBuffer(image);
  const { rotation, crop, maxSize } = validate(preparation);
  assertPixelLimit(image);
  const sharp = await loadSharp();
  try {
    const metadata = await sharp(image, SHARP_LIMITS).metadata();
    const format = metadata.format in MIMES ? (metadata.format as "png" | "jpeg" | "webp") : "png";
    // Les orientations EXIF 5 à 8 échangent largeur et hauteur.
    const sideways = (metadata.orientation ?? 1) >= 5;
    const shown = sideways
      ? { width: metadata.height, height: metadata.width }
      : { width: metadata.width, height: metadata.height };

    const fits = maxSize === null || Math.max(shown.width, shown.height) <= maxSize;
    if (rotation === 0 && crop === null && fits) {
      return { bytes: image, mime: MIMES[metadata.format] ?? `image/${metadata.format}`, ...shown };
    }

    const turned = rotation === 90 || rotation === 270
      ? { width: shown.height, height: shown.width }
      : shown;
    // Deux passes quand il y a un cadre : sharp ordonne lui-même ses opérations, et le cadre doit
    // porter sur l'image déjà tournée. La passe intermédiaire reste en mémoire, sans compression.
    let pipeline = sharp(image, SHARP_LIMITS).autoOrient();
    if (rotation !== 0) pipeline = pipeline.rotate(rotation);
    if (crop !== null) {
      const left = Math.min(turned.width - 1, Math.round(crop.x * turned.width));
      const top = Math.min(turned.height - 1, Math.round(crop.y * turned.height));
      const width = Math.max(1, Math.min(turned.width - left, Math.round(crop.width * turned.width)));
      const height = Math.max(1, Math.min(turned.height - top, Math.round(crop.height * turned.height)));
      const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
      pipeline = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
        .extract({ left, top, width, height });
    }
    if (maxSize !== null) {
      pipeline = pipeline.resize({ width: maxSize, height: maxSize, fit: "inside", withoutEnlargement: true });
    }
    if (format === "jpeg") pipeline = pipeline.jpeg({ quality: 90 });
    else if (format === "webp") pipeline = pipeline.webp({ quality: 90 });
    else pipeline = pipeline.png();
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return { bytes: data, mime: MIMES[format]!, width: info.width, height: info.height };
  } catch (error) {
    throw unreadable(error);
  }
}
