// Chargement différé de sharp : la bibliothèque native n'est demandée qu'au premier traitement
// d'image. Rien d'autre dans le dépôt n'en dépend au démarrage.
export type SharpModule = typeof import("sharp").default;
import { MAX_IMAGE_PIXELS, describeLimit, oversized } from "./dimensions.ts";

/** Borne donnée à sharp pour ce que l'en-tête n'a pas permis de vérifier (format inconnu, en-tête incomplet). */
export const SHARP_LIMITS = { limitInputPixels: MAX_IMAGE_PIXELS };

/** Refuse une image démesurée d'après son en-tête, avant tout décodage. */
export function assertPixelLimit(image: Buffer): void {
  const size = oversized(image);
  if (size) throw new ImageError("too_large", `Image trop grande : ${describeLimit(size)}.`);
}

export type ImageErrorCode = "invalid" | "unavailable" | "unreadable" | "too_large";

export class ImageError extends Error {
  readonly code: ImageErrorCode;
  constructor(code: ImageErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ImageError";
    this.code = code;
  }
}

let loaded: Promise<SharpModule> | undefined;

/** `importer` ne sert qu'aux essais : il permet de simuler l'absence de la bibliothèque. */
export function loadSharp(importer?: () => Promise<{ default: SharpModule }>): Promise<SharpModule> {
  if (importer) return load(importer);
  loaded ??= load(() => import("sharp"));
  loaded.catch(() => { loaded = undefined; }); // une installation faite entre-temps sera vue au prochain appel
  return loaded;
}

async function load(importer: () => Promise<{ default: SharpModule }>): Promise<SharpModule> {
  try {
    return (await importer()).default;
  } catch (error) {
    throw new ImageError(
      "unavailable",
      "La préparation des images demande la bibliothèque sharp, qui n'est pas installée ou pas utilisable sur cette machine. Lancez : npm install sharp",
      { cause: error },
    );
  }
}

/** Refuse ce qui n'est pas un contenu d'image, avant tout appel à sharp. */
export function assertBuffer(image: unknown): asserts image is Buffer {
  if (!Buffer.isBuffer(image) || image.length === 0) {
    throw new ImageError("invalid", "L'image doit être fournie sous forme d'octets non vides.");
  }
}

export function unreadable(error: unknown): ImageError {
  if (error instanceof ImageError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new ImageError("unreadable", `Image illisible : ${detail}`, { cause: error });
}
