// Lecture d'un dossier d'images pour la commande submit.
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { describeLimit, oversized } from "../images/dimensions.ts";
import { join } from "node:path";
import type { NewPage } from "../types.ts";
import { detectImageMime } from "./images.ts";

const byName = new Intl.Collator(undefined, { numeric: true }); // page2 avant page10

// Assez pour le type, et le plus souvent pour les dimensions (un JPEG peut les porter après ses métadonnées).
const HEADER_BYTES = 256 * 1024;

function header(path: string): Buffer {
  const bytes = Buffer.alloc(HEADER_BYTES);
  const file = openSync(path, "r");
  try {
    return bytes.subarray(0, readSync(file, bytes, 0, bytes.length, 0));
  } finally {
    closeSync(file);
  }
}

/** Images du dossier (sans ses sous-dossiers) dans l'ordre des noms. Une image trop grosse annule tout. */
export function readImages(dir: string, maxImageBytes: number, warn: (message: string) => void): NewPage[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    throw new Error(`Dossier illisible : ${dir} (${(error as NodeJS.ErrnoException).code})`);
  }
  const pages: NewPage[] = [];
  for (const name of names.filter((n) => !n.startsWith(".")).sort(byName.compare)) {
    const path = join(dir, name);
    const stats = statSync(path);
    if (!stats.isFile()) continue;
    const start = header(path);
    const mime = detectImageMime(start);
    if (!mime) {
      warn(`Ignoré (ni PNG, ni JPEG, ni WebP) : ${name}`);
      continue;
    }
    if (stats.size > maxImageBytes) {
      throw new Error(`Image trop grosse : ${name} (${stats.size} octets, maximum ${maxImageBytes}). Rien n'a été soumis.`);
    }
    const huge = oversized(start);
    if (huge) throw new Error(`Image trop grande : ${name} (${describeLimit(huge)}). Rien n'a été soumis.`);
    // Contenu lu à la demande : l'enregistrement traite les images une à une.
    pages.push({ name, mime, get bytes() { return readFileSync(path); } });
  }
  return pages;
}
