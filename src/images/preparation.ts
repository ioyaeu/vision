// Préparation d'une page telle qu'elle est enregistrée et échangée : rotation et cadre, rien d'autre.
// Validation stricte des entrées : tout champ inconnu ou toute valeur hors bornes est refusé.
import { createHash } from "node:crypto";
import type { PagePreparation } from "../types.ts";
import { assertBox, assertRotation } from "./prepare.ts";
import { ImageError } from "./sharp.ts";

export const NO_PREPARATION: PagePreparation = Object.freeze({ rotation: 0, crop: null });

const BOX_KEYS = ["height", "width", "x", "y"];
/** Les fractions sont gardées au millionième : assez pour une image de un million de pixels de côté. */
const PRECISION = 1e6;
const round = (value: number) => Math.round(value * PRECISION) / PRECISION;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Rien à faire : l'image d'origine convient telle quelle. */
export function isIdentity(preparation: PagePreparation | undefined | null): boolean {
  return !preparation || (preparation.rotation === 0 && preparation.crop === null);
}

/**
 * Lit `{ rotation?, crop? }` ; absent (undefined) : aucune préparation. Lève une ImageError « invalid ».
 * Le cadre de l'image entière est rendu comme une absence de cadre.
 */
export function parsePreparation(value: unknown): PagePreparation {
  if (value === undefined) return { ...NO_PREPARATION };
  if (!isPlainObject(value)) throw new ImageError("invalid", "La préparation doit être un objet { rotation, crop }.");
  const unknown = Object.keys(value).filter((key) => key !== "rotation" && key !== "crop");
  if (unknown.length > 0) throw new ImageError("invalid", `Préparation : champ non prévu « ${unknown[0]!.slice(0, 40)} ».`);
  const { rotation = 0, crop = null } = value;
  assertRotation(rotation);
  if (crop === null) return { rotation, crop: null };
  if (!isPlainObject(crop) || Object.keys(crop).sort().join() !== BOX_KEYS.join()) {
    throw new ImageError("invalid", "Le cadre doit donner x, y, width et height, et rien d'autre.");
  }
  assertBox(crop);
  const x = round(crop.x), y = round(crop.y);
  const box = { x, y, width: Math.min(round(crop.width), round(1 - x)), height: Math.min(round(crop.height), round(1 - y)) };
  if (box.width <= 0 || box.height <= 0) throw new ImageError("invalid", "Le cadre est vide.");
  const whole = box.x === 0 && box.y === 0 && box.width === 1 && box.height === 1;
  return { rotation, crop: whole ? null : box };
}

/** Nom stable d'une préparation, pour le cache des images préparées. */
export function preparationKey(preparation: PagePreparation): string {
  const { rotation, crop } = preparation;
  const text = JSON.stringify([rotation, crop && [crop.x, crop.y, crop.width, crop.height]]);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
