// Détection du cadre de la feuille dans une numérisation ou une capture d'écran.
//
// Algorithme (composantes connexes sur seuil), sur une copie réduite en niveaux de gris :
//  1. Seuil d'Otsu : chaque pixel est « clair » ou « sombre ». Si les deux groupes sont trop
//     proches (image unie, page sombre, bruit fin), il n'y a pas de cadre.
//  2. Les pixels clairs voisins (haut, bas, gauche, droite) sont regroupés en taches.
//  3. Une feuille est une tache claire pleine, ENTOURÉE DE SOMBRE. C'est ce qui la distingue du
//     fond clair d'une visionneuse, qui touche les bords de l'image, et d'une image déjà
//     recadrée. Pour chaque tache assez grande sont mesurés :
//       - l'entourage : part du pourtour de son rectangle englobant bordée de pixels sombres
//         (un côté collé au bord de l'image compte pour zéro) ;
//       - le remplissage : part du rectangle englobant couverte par la tache, trous comblés
//         ligne par ligne (le texte ne compte donc pas ; une feuille de travers reste haute).
//     La confiance est le produit des deux, entre 0 et 1.
//  4. Parmi les taches dont la confiance atteint le seuil, la plus grande est retenue : un
//     panneau de boutons ou le début de la page suivante sont plus petits. Son rectangle
//     englobant contient toute la feuille, même de travers ; une marge de sécurité l'élargit.
//
// Étape préalable pour les captures d'écran d'une visionneuse : quand le pourtour de l'image est
// d'une couleur claire et unie, tout ce qui s'en écarte est du « contenu », et sa plus grande
// tache est la bande de numérisation (un panneau de boutons, la numérisation suivante sont des
// taches plus petites). La feuille est alors cherchée, par les étapes 1 à 4, dans le rectangle
// de cette bande seulement. Un côté de feuille qui coïncide avec le bord de la bande est un bord
// valable : le papier peut toucher le fond clair de la visionneuse, dont seul un faible écart de
// niveau le sépare. Deux côtés au moins doivent tout de même être bordés de sombre, sans quoi un
// bloc sombre sur une page blanche passerait pour une numérisation. Si cette étape ne donne
// rien, la recherche reprend sur l'image entière.
//
// Le cadre vise la feuille, pas le bloc de texte. Rien n'est redressé : seul un rectangle droit
// est proposé.
import { ImageError, assertBuffer, loadSharp, unreadable, SHARP_LIMITS, assertPixelLimit } from "./sharp.ts";
import { assertRotation } from "./prepare.ts";
import type { Box, Rotation } from "./prepare.ts";

/** Marge ajoutée de chaque côté du cadre, en fraction de l'image. */
export const DEFAULT_MARGIN = 0.02;
/**
 * Confiance minimale pour proposer un cadre. Une feuille entourée de sombre sur ses quatre côtés
 * obtient près de 1 ; collée à un bord de l'image, environ 0,75 ; collée à deux bords, 0,5 au
 * plus : elle n'est alors pas proposée. Dans la bande de numérisation d'une capture, un côté
 * confondu avec le bord de la bande vaut 0,8.
 */
export const MIN_CONFIDENCE = 0.6;

/** Grand côté de la copie de travail, en pixels. */
const WORK_SIZE = 800;
/** Écart minimal de luminosité moyenne entre clair et sombre (sur 255). */
const MIN_CONTRAST = 50;
/** Une feuille couvre au moins cette part de l'image. */
const MIN_AREA = 0.05;
/** Au-delà de cette part de l'image dans les deux sens, il n'y a rien à recadrer. */
const WHOLE_IMAGE = 0.97;
/** Remplissage à partir duquel la tache compte comme un rectangle plein. */
const FULL_FILL = 0.8;
/** Écart de niveau toléré autour de la couleur du pourtour pour la dire unie. */
const BORDER_TOLERANCE = 6;
/** Part du pourtour qui doit avoir cette couleur. */
const BORDER_MAJORITY = 0.5;
/** Une ligne ou une colonne appartient à la bande si elle en porte au moins cette part. */
const BAND_PROFILE = 0.5;
/** Une ligne ou une colonne appartient à la feuille si elle en porte au moins cette part. */
const SHEET_PROFILE = 0.1;
/** Valeur d'un côté de feuille confondu avec le bord de la bande : valable, mais moins probant. */
const BAND_EDGE = 0.8;
/** Dans une bande, nombre de côtés que le sombre doit border pour de bon. */
const BAND_DARK_SIDES = 2;

export interface DetectOptions {
  /** Marge de sécurité, en fraction de l'image (0 à 0,5). 2 % par défaut. */
  margin?: number;
  /** Seuil de confiance sous lequel rien n'est proposé. `MIN_CONFIDENCE` par défaut. */
  minConfidence?: number;
  /** Rotation appliquée avant la détection : le cadre rendu vaut pour l'image tournée. */
  rotation?: Rotation;
}

export interface DetectedPage { box: Box; confidence: number; }

/**
 * Cherche le rectangle de la feuille. Le cadre est en fractions de l'image après orientation
 * EXIF et rotation : il se passe tel quel à `prepare`. Rend `null` quand aucun cadre n'est sûr.
 */
export async function detectPage(image: Buffer, options: DetectOptions = {}): Promise<DetectedPage | null> {
  assertBuffer(image);
  const { margin = DEFAULT_MARGIN, minConfidence = MIN_CONFIDENCE, rotation = 0 } = options;
  if (typeof margin !== "number" || !(margin >= 0 && margin <= 0.5)) {
    throw new ImageError("invalid", "La marge doit être une fraction entre 0 et 0,5.");
  }
  if (typeof minConfidence !== "number" || !(minConfidence >= 0 && minConfidence <= 1)) {
    throw new ImageError("invalid", "Le seuil de confiance doit être compris entre 0 et 1.");
  }
  assertRotation(rotation);

  assertPixelLimit(image);
  const sharp = await loadSharp();
  let pixels: Buffer, width: number, height: number;
  try {
    let pipeline = sharp(image, SHARP_LIMITS).autoOrient();
    if (rotation !== 0) pipeline = pipeline.rotate(rotation);
    const { data, info } = await pipeline
      .resize({ width: WORK_SIZE, height: WORK_SIZE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Une image à un seul canal sort telle quelle ; sinon seul le premier canal est lu.
    pixels = data; width = info.width; height = info.height;
    if (info.channels !== 1) {
      pixels = Buffer.alloc(width * height);
      for (let i = 0; i < pixels.length; i++) pixels[i] = data[i * info.channels]!;
    }
  } catch (error) {
    throw unreadable(error);
  }

  const found = findInBand(pixels, width, height, minConfidence) ?? findSheet(pixels, width, height, minConfidence);
  if (!found) return null;
  const left = Math.max(0, found.left / width - margin), top = Math.max(0, found.top / height - margin);
  const right = Math.min(1, (found.right + 1) / width + margin), bottom = Math.min(1, (found.bottom + 1) / height + margin);
  return { box: { x: left, y: top, width: right - left, height: bottom - top }, confidence: found.confidence };
}

interface Blob { left: number; top: number; right: number; bottom: number; confidence: number; }

interface Patch {
  count: number; left: number; top: number; right: number; bottom: number;
  /** Étendue de la tache sur chaque ligne ; valable seulement pendant la visite. */
  first: Int32Array; last: Int32Array;
}

/**
 * Parcourt les taches de pixels retenus par `inside`, voisins par les côtés. `labels`, s'il est
 * donné, reçoit pour chaque pixel le rang de sa tache (à partir de 1, dans l'ordre des visites).
 */
function patches(
  width: number, height: number, inside: (index: number) => boolean, visit: (patch: Patch) => void,
  labels?: Int32Array,
): void {
  const total = width * height;
  const seen = new Uint8Array(total);
  const stack = new Int32Array(total);
  const first = new Int32Array(height), last = new Int32Array(height);
  let rank = 0;
  for (let start = 0; start < total; start++) {
    if (seen[start] || !inside(start)) continue;
    let size = 0, count = 0;
    rank++;
    let left = width, right = -1, top = height, bottom = -1;
    stack[size++] = start;
    seen[start] = 1;
    while (size > 0) {
      const index = stack[--size]!;
      const x = index % width, y = (index - x) / width;
      count++;
      if (labels) labels[index] = rank;
      if (y < top || y > bottom) { first[y] = x; last[y] = x; }
      else { if (x < first[y]!) first[y] = x; if (x > last[y]!) last[y] = x; }
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x > 0 && !seen[index - 1] && inside(index - 1)) { seen[index - 1] = 1; stack[size++] = index - 1; }
      if (x < width - 1 && !seen[index + 1] && inside(index + 1)) { seen[index + 1] = 1; stack[size++] = index + 1; }
      if (y > 0 && !seen[index - width] && inside(index - width)) { seen[index - width] = 1; stack[size++] = index - width; }
      if (y < height - 1 && !seen[index + width] && inside(index + width)) { seen[index + width] = 1; stack[size++] = index + width; }
    }
    visit({ count, left, top, right, bottom, first, last });
  }
}

/** Couleur du pourtour de l'image si elle est claire et unie, sinon `null`. */
function borderLevel(pixels: Buffer, width: number, height: number): number | null {
  const histogram = new Int32Array(256);
  let total = 0;
  const add = (x: number, y: number): void => { histogram[pixels[y * width + x]!]!++; total++; };
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { add(0, y); add(width - 1, y); }
  let mode = 0;
  for (let level = 1; level < 256; level++) if (histogram[level]! > histogram[mode]!) mode = level;
  if (mode < 128) return null;
  let close = 0;
  for (let level = Math.max(0, mode - BORDER_TOLERANCE); level <= Math.min(255, mode + BORDER_TOLERANCE); level++) close += histogram[level]!;
  return close >= BORDER_MAJORITY * total ? mode : null;
}

/**
 * Plus longue suite de lignes (ou de colonnes) qui portent une part suffisante d'une tache.
 * La référence est le compte de la ligne médiane, chaque ligne pesant son nombre de pixels :
 * un trait d'interface d'un pixel de haut, relié à la bande et large comme l'écran, ne la fausse pas.
 * Les bouts de tache hors de cette suite (trait relié par un pont d'un pixel) sont ainsi écartés.
 */
function span(counts: Int32Array, share: number): { start: number; length: number } {
  const sorted = Int32Array.from(counts).sort();
  let total = 0;
  for (const count of sorted) total += count;
  let reference = 0, seen = 0;
  for (const count of sorted) {
    seen += count;
    reference = count;
    if (seen * 2 >= total) break;
  }
  let best = { start: 0, length: 0 }, start = -1;
  for (let i = 0; i <= counts.length; i++) {
    const kept = i < counts.length && counts[i]! >= share * reference;
    if (kept && start < 0) start = i;
    if (!kept && start >= 0) {
      if (i - start > best.length) best = { start, length: i - start };
      start = -1;
    }
  }
  return best;
}

/** Cherche la feuille dans la bande de numérisation d'une capture à fond clair uni. */
function findInBand(pixels: Buffer, width: number, height: number, minConfidence: number): Blob | null {
  const level = borderLevel(pixels, width, height);
  if (level === null) return null;

  // Plus grande tache de contenu : la bande de numérisation.
  const labels = new Int32Array(pixels.length);
  const largest = { label: 0, size: 0 };
  let label = 0;
  patches(width, height, (index) => Math.abs(pixels[index]! - level) > BORDER_TOLERANCE, (patch) => {
    label++;
    if (patch.count > largest.size) { largest.label = label; largest.size = patch.count; }
  }, labels);
  if (largest.size < MIN_AREA * pixels.length) return null;

  // Rectangle de la bande par profils : les lignes et colonnes qui n'en portent qu'un bout
  // (panneau accolé, trait d'interface, bavure) sont écartées. Les reflets du papier, aussi
  // clairs que le fond, ne font que quelques trous dans ces comptes.
  const rows = new Int32Array(height), columns = new Int32Array(width);
  for (let y = 0, index = 0; y < height; y++) {
    for (let x = 0; x < width; x++, index++) {
      if (labels[index] === largest.label) { rows[y]!++; columns[x]!++; }
    }
  }
  const { start: y0, length: bandHeight } = span(rows, BAND_PROFILE);
  const { start: x0, length: bandWidth } = span(columns, BAND_PROFILE);
  if (bandWidth * bandHeight < MIN_AREA * pixels.length) return null;
  if (bandWidth >= WHOLE_IMAGE * width && bandHeight >= WHOLE_IMAGE * height) return null;

  const inner = Buffer.alloc(bandWidth * bandHeight);
  for (let y = 0; y < bandHeight; y++) {
    pixels.copy(inner, y * bandWidth, (y0 + y) * width + x0, (y0 + y) * width + x0 + bandWidth);
  }
  const sheet = findSheetInBand(inner, bandWidth, bandHeight, minConfidence);
  if (!sheet) return null;
  return { left: sheet.left + x0, top: sheet.top + y0, right: sheet.right + x0, bottom: sheet.bottom + y0, confidence: sheet.confidence };
}

/** Seuil d'Otsu, ou `null` si clair et sombre ne se distinguent pas assez. */
function threshold(pixels: Buffer): number | null {
  const histogram = new Float64Array(256);
  for (let i = 0; i < pixels.length; i++) histogram[pixels[i]!]!++;
  let total = 0;
  for (let level = 0; level < 256; level++) total += level * histogram[level]!;
  let best = -1, bestLevel = 0, bestContrast = 0, count = 0, sum = 0;
  for (let level = 0; level < 255; level++) {
    count += histogram[level]!;
    sum += level * histogram[level]!;
    const rest = pixels.length - count;
    if (count === 0 || rest === 0) continue;
    const dark = sum / count, light = (total - sum) / rest;
    const variance = count * rest * (light - dark) ** 2;
    if (variance > best) { best = variance; bestLevel = level; bestContrast = light - dark; }
  }
  return bestContrast >= MIN_CONTRAST ? bestLevel : null;
}

/** Plus grande tache claire entourée de sombre, sur l'image entière. */
function findSheet(pixels: Buffer, width: number, height: number, minConfidence: number): Blob | null {
  const limit = threshold(pixels);
  if (limit === null) return null;
  const light = (index: number): boolean => pixels[index]! > limit;
  const dark = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && !light(y * width + x);
  const kept: { best: Blob | null; area: number } = { best: null, area: 0 };

  patches(width, height, light, ({ count, left, top, right, bottom, first, last }) => {
    if (count < MIN_AREA * pixels.length) return;
    const boxWidth = right - left + 1, boxHeight = bottom - top + 1;
    // Une tache qui couvre l'image ne laisse rien à recadrer.
    if (boxWidth >= WHOLE_IMAGE * width && boxHeight >= WHOLE_IMAGE * height) return;

    let filled = 0;
    for (let y = top; y <= bottom; y++) filled += last[y]! - first[y]! + 1;
    const fill = filled / (boxWidth * boxHeight);

    // Entourage : pixels sombres juste à l'extérieur du rectangle englobant, côté par côté.
    let surround = 0;
    for (const y of [top - 1, bottom + 1]) {
      let sombre = 0;
      for (let x = left; x <= right; x++) if (dark(x, y)) sombre++;
      surround += sombre / boxWidth / 4;
    }
    for (const x of [left - 1, right + 1]) {
      let sombre = 0;
      for (let y = top; y <= bottom; y++) if (dark(x, y)) sombre++;
      surround += sombre / boxHeight / 4;
    }

    const confidence = surround * Math.min(1, fill / FULL_FILL);
    const area = boxWidth * boxHeight;
    if (confidence >= minConfidence && area > kept.area) {
      kept.best = { left, top, right, bottom, confidence };
      kept.area = area;
    }
  });
  return kept.best;
}

/**
 * Plus grande tache claire dans le rectangle d'une bande de numérisation. Deux différences avec
 * l'image entière. Un bord du rectangle vaut bord de feuille. Et le cadre vient des profils de la
 * tache plutôt que de son rectangle englobant : le papier qui touche le bord de la bande y rejoint
 * par un filet de pixels les traits clairs de l'interface, qu'il ne faut pas englober.
 */
function findSheetInBand(pixels: Buffer, width: number, height: number, minConfidence: number): Blob | null {
  const limit = threshold(pixels);
  if (limit === null) return null;
  const light = (index: number): boolean => pixels[index]! > limit;
  const labels = new Int32Array(pixels.length);
  const candidates: { rank: number; left: number; top: number; right: number; bottom: number }[] = [];
  let rank = 0;
  patches(width, height, light, ({ count, left, top, right, bottom }) => {
    rank++;
    if (count >= MIN_AREA * pixels.length) candidates.push({ rank, left, top, right, bottom });
  }, labels);

  const kept: { best: Blob | null; area: number } = { best: null, area: 0 };
  for (const candidate of candidates) {
    const own = (x: number, y: number): boolean => labels[y * width + x] === candidate.rank;
    const rows = new Int32Array(candidate.bottom - candidate.top + 1);
    const columns = new Int32Array(candidate.right - candidate.left + 1);
    for (let y = candidate.top; y <= candidate.bottom; y++) {
      for (let x = candidate.left; x <= candidate.right; x++) {
        if (own(x, y)) { rows[y - candidate.top]!++; columns[x - candidate.left]!++; }
      }
    }
    const vertical = span(rows, SHEET_PROFILE), horizontal = span(columns, SHEET_PROFILE);
    if (vertical.length === 0 || horizontal.length === 0) continue;
    const top = candidate.top + vertical.start, bottom = top + vertical.length - 1;
    const left = candidate.left + horizontal.start, right = left + horizontal.length - 1;
    const boxWidth = right - left + 1, boxHeight = bottom - top + 1;

    // Remplissage, trous comblés ligne par ligne.
    let filled = 0;
    for (let y = top; y <= bottom; y++) {
      let first = left, last = right;
      while (first <= right && !own(first, y)) first++;
      while (last > first && !own(last, y)) last--;
      if (first <= right) filled += last - first + 1;
    }
    const fill = filled / (boxWidth * boxHeight);

    // Entourage : sombre juste à l'extérieur du cadre, ou bord de la bande.
    const sides: number[] = [];
    let bordered = 0;
    for (const y of [top - 1, bottom + 1]) {
      if (y < 0 || y >= height) { sides.push(BAND_EDGE); continue; }
      let sombre = 0;
      for (let x = left; x <= right; x++) if (!light(y * width + x)) sombre++;
      sides.push(sombre / boxWidth);
      if (sombre >= 0.5 * boxWidth) bordered++;
    }
    for (const x of [left - 1, right + 1]) {
      if (x < 0 || x >= width) { sides.push(BAND_EDGE); continue; }
      let sombre = 0;
      for (let y = top; y <= bottom; y++) if (!light(y * width + x)) sombre++;
      sides.push(sombre / boxHeight);
      if (sombre >= 0.5 * boxHeight) bordered++;
    }
    if (bordered < BAND_DARK_SIDES) continue;

    const surround = (sides[0]! + sides[1]! + sides[2]! + sides[3]!) / 4;
    const confidence = surround * Math.min(1, fill / FULL_FILL);
    const area = boxWidth * boxHeight;
    if (confidence >= minConfidence && area > kept.area) {
      kept.best = { left, top, right, bottom, confidence };
      kept.area = area;
    }
  }
  return kept.best;
}
