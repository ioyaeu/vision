// Choix des images d'un dossier : premier niveau seulement, sans fichiers cachés, en ordre naturel.
import { sortByName } from "./natural-sort.js";

const IMAGE_NAME = /\.(png|jpe?g|webp)$/i;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const pathOf = (file) => (file.webkitRelativePath || file.relativePath || "").split("/").filter(Boolean);

export function isImage(file) {
  return IMAGE_TYPES.has(file.type) || (!file.type && IMAGE_NAME.test(file.name)) || IMAGE_NAME.test(file.name);
}

/** Images retenues pour l'envoi, comme la commande « submit » : sous-dossiers et fichiers cachés ignorés. */
export function selectImages(files) {
  const kept = [...files].filter((file) =>
    pathOf(file).length <= 2 && !file.name.startsWith(".") && isImage(file));
  return sortByName(kept);
}

/** Nom du dossier choisi, ou texte vide pour des fichiers isolés. */
export function folderName(files) {
  for (const file of files) {
    const parts = pathOf(file);
    if (parts.length >= 2) return parts[0];
  }
  return "";
}
