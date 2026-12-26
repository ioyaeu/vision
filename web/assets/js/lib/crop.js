// Cadre et rotation d'une page, sans affichage. Un cadre est donné en fractions (0 à 1) de l'image
// déjà tournée, origine en haut à gauche ; la rotation est un nombre de quarts de tour vers la droite.

export const FULL = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });
/** Plus petit côté d'un cadre, en fraction de l'image. */
export const MIN_SIZE = 0.02;
/** Poignées : coins et milieux des côtés, nommés par les points cardinaux. */
export const HANDLES = Object.freeze(["nw", "n", "ne", "e", "se", "s", "sw", "w"]);

const PRECISION = 1e6;
const round = (value) => Math.round(value * PRECISION) / PRECISION;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const isBox = (box) => box !== null && typeof box === "object"
  && [box.x, box.y, box.width, box.height].every((value) => typeof value === "number" && Number.isFinite(value));

/** 0, 90, 180 ou 270 ; toute autre valeur qu'un multiple de 90 vaut 0. */
export function normalizeRotation(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value % 90 !== 0) return 0;
  return ((value % 360) + 360) % 360;
}

export function rotate(rotation, delta) {
  return normalizeRotation(normalizeRotation(rotation) + delta);
}

/** Dimensions de l'image une fois tournée. */
export function turnedSize(width, height, rotation) {
  return normalizeRotation(rotation) % 180 === 0 ? { width, height } : { width: height, height: width };
}

/** Cadre ramené dans l'image, avec une taille minimale ; une valeur illisible rend l'image entière. */
export function clampBox(box, min = MIN_SIZE) {
  if (!isBox(box)) return { ...FULL };
  const width = clamp(box.width, min, 1);
  const height = clamp(box.height, min, 1);
  return { x: clamp(box.x, 0, 1 - width), y: clamp(box.y, 0, 1 - height), width, height };
}

/** Vrai quand le cadre couvre toute l'image : il n'y a alors rien à recadrer. */
export function isFull(box) {
  if (!isBox(box)) return true;
  const rounded = { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
  return rounded.x <= 0 && rounded.y <= 0 && rounded.width >= 1 && rounded.height >= 1;
}

/** Déplace le cadre sans changer sa taille ; il bute sur les bords de l'image. */
export function moveBox(box, dx, dy) {
  const current = clampBox(box);
  return { ...current, x: clamp(current.x + dx, 0, 1 - current.width), y: clamp(current.y + dy, 0, 1 - current.height) };
}

/** Déplace le côté ou le coin d'une poignée ; le côté opposé ne bouge pas et la taille minimale est gardée. */
export function resizeBox(box, handle, dx, dy, min = MIN_SIZE) {
  const current = clampBox(box, min);
  if (!HANDLES.includes(handle)) return current;
  let left = current.x, top = current.y, right = current.x + current.width, bottom = current.y + current.height;
  if (handle.includes("w")) left = clamp(left + dx, 0, right - min);
  if (handle.includes("e")) right = clamp(right + dx, left + min, 1);
  if (handle.includes("n")) top = clamp(top + dy, 0, bottom - min);
  if (handle.includes("s")) bottom = clamp(bottom + dy, top + min, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Effet d'une flèche du clavier sur le cadre (`target` : « move ») ou sur une poignée ; null pour toute autre touche. */
export function nudgeBox(box, target, key, step) {
  if (!Object.hasOwn(ARROWS, key)) return null;
  const [dx, dy] = ARROWS[key];
  return target === "move" ? moveBox(box, dx * step, dy * step) : resizeBox(box, target, dx * step, dy * step);
}

/** Cadre de la même zone après avoir tourné l'image de `delta` (multiple de 90, positif vers la droite). */
export function turnBox(box, delta) {
  const { x, y, width, height } = isBox(box) ? box : FULL;
  switch (normalizeRotation(delta)) {
    case 90: return { x: 1 - (y + height), y: x, width: height, height: width };
    case 180: return { x: 1 - (x + width), y: 1 - (y + height), width, height };
    case 270: return { x: y, y: 1 - (x + width), width: height, height: width };
    default: return { x, y, width, height };
  }
}

/** Cadre de l'image tournée, exprimé dans l'image d'origine, et l'inverse. */
export const toOriginal = (box, rotation) => turnBox(box, -normalizeRotation(rotation));
export const fromOriginal = (box, rotation) => turnBox(box, normalizeRotation(rotation));

/**
 * Rectangle en pixels gardé par le service, pour une image d'origine de `width` × `height` : mêmes
 * arrondis que la préparation côté serveur (src/images/prepare.ts).
 */
export function toPixels(box, width, height, rotation = 0) {
  const turned = turnedSize(width, height, rotation);
  const current = isBox(box) ? box : FULL;
  const left = Math.min(turned.width - 1, Math.round(current.x * turned.width));
  const top = Math.min(turned.height - 1, Math.round(current.y * turned.height));
  return {
    left, top,
    width: Math.max(1, Math.min(turned.width - left, Math.round(current.width * turned.width))),
    height: Math.max(1, Math.min(turned.height - top, Math.round(current.height * turned.height))),
  };
}

export function fromPixels(rect, width, height, rotation = 0) {
  const turned = turnedSize(width, height, rotation);
  if (!(turned.width > 0) || !(turned.height > 0)) return { ...FULL };
  return { x: rect.left / turned.width, y: rect.top / turned.height, width: rect.width / turned.width, height: rect.height / turned.height };
}

/** Part de la surface de l'image gardée par le cadre (1 sans cadre). */
export function keptShare(box) {
  return isBox(box) ? clamp(box.width, 0, 1) * clamp(box.height, 0, 1) : 1;
}

/** Préparation telle que le service l'attend : fractions au millionième, pas de cadre pour l'image entière. */
export function toPreparation(rotation, box) {
  const turn = normalizeRotation(rotation);
  if (isFull(box)) return { rotation: turn, crop: null };
  const current = clampBox(box, 1 / PRECISION);
  const x = round(current.x), y = round(current.y);
  // Après arrondi, le cadre ne dépasse jamais le bord.
  return { rotation: turn, crop: { x, y, width: Math.min(round(current.width), round(1 - x)), height: Math.min(round(current.height), round(1 - y)) } };
}

export function isIdentity(preparation) {
  const { rotation, crop } = toPreparation(preparation?.rotation ?? 0, preparation?.crop ?? null);
  return rotation === 0 && crop === null;
}

/** Même rotation et même cadre, aux arrondis près ; une préparation absente vaut « aucune ». */
export function samePreparation(a, b) {
  const left = toPreparation(a?.rotation ?? 0, a?.crop ?? null);
  const right = toPreparation(b?.rotation ?? 0, b?.crop ?? null);
  if (left.rotation !== right.rotation || (left.crop === null) !== (right.crop === null)) return false;
  return left.crop === null || ["x", "y", "width", "height"].every((key) => left.crop[key] === right.crop[key]);
}

// --- Série de pages (un dossier) : chaque page garde sa propre préparation, toujours modifiable ---

/**
 * Pages concernées par une application depuis la page de rang `index` : toutes (« all »), ou une sur deux
 * (« alternate ») — les pages du même côté d'un livre numérisé, de même parité que la page affichée dans
 * l'ordre du dossier, avant comme après elle. Une page non modifiable (déjà envoyée) n'est jamais
 * touchée et garde son rang : elle ne décale pas la parité des suivantes.
 */
export function applyScope(editable, index, scope) {
  const inside = Number.isInteger(index) && index >= 0 && index < editable.length;
  return editable.map((allowed, rank) => inside && Boolean(allowed) && (scope === "all" || (scope === "alternate" && (rank - index) % 2 === 0)));
}

/** Le même cadre pour toutes les pages modifiables (`editable[i]`) ; `null` ou l'image entière retire le cadre. */
export function applyCrop(preparations, crop, editable) {
  return preparations.map((page, index) => (editable[index]
    ? { rotation: normalizeRotation(page?.rotation ?? 0), crop: isFull(crop) ? null : clampBox(crop) }
    : page));
}

/** La même rotation pour toutes les pages modifiables ; le cadre de chacune suit son image. */
export function applyRotation(preparations, rotation, editable) {
  const turn = normalizeRotation(rotation);
  return preparations.map((page, index) => {
    if (!editable[index]) return page;
    const from = normalizeRotation(page?.rotation ?? 0);
    return { rotation: turn, crop: isFull(page?.crop) ? null : turnBox(page.crop, turn - from) };
  });
}

export function countPrepared(preparations) {
  return {
    cropped: preparations.filter((page) => !isFull(page?.crop)).length,
    rotated: preparations.filter((page) => normalizeRotation(page?.rotation ?? 0) !== 0).length,
  };
}
