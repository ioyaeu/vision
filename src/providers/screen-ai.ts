// Lecteur facultatif de la double passe : le texte est reconnu par la bibliothèque d'OCR « Screen AI »
// que Chrome télécharge dans le profil de l'utilisateur, au moyen d'un petit programme C compilé à
// part (tools/screen-ai-ocr.c). La bibliothèque et ses modèles appartiennent à Google : ils ne sont
// ni distribués ni copiés par ce projet, seulement chargés depuis l'endroit où Chrome les a mis.
// macOS seulement pour l'instant (Linux à venir) ; rien d'autre n'en dépend.
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderError, abbreviate } from "./common.ts";

export const SCREEN_AI = "screen-ai";

const BINARY = fileURLToPath(new URL("../../tools/bin/screen-ai-ocr", import.meta.url));
const LIBRARY = "libchromescreenai.so";
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** Code de sortie du programme quand le composant de Chrome est introuvable. */
const COMPONENT_MISSING = 3;

const HOW_TO_GET =
  "Le composant Screen AI de Chrome est introuvable. Dans Chrome, ouvrez chrome://components, cherchez « Screen AI » " +
  "et cliquez sur « Rechercher des mises à jour » ; ou désignez son dossier par VISION_SCREEN_AI_DIR.";

type Env = Record<string, string | undefined>;

// « 153.10 » est plus haute que « 153.8 » : les versions se comparent nombre par nombre.
function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number), right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Dossier du composant : celui de VISION_SCREEN_AI_DIR, sinon la version la plus haute que Chrome a
 * téléchargée. null s'il n'y en a pas, ou s'il ne contient pas la bibliothèque.
 */
export function screenAiComponentDir(env: Env = process.env, home: string = homedir()): string | null {
  const hasLibrary = (dir: string) => existsSync(join(dir, LIBRARY));
  if (env.VISION_SCREEN_AI_DIR) return hasLibrary(env.VISION_SCREEN_AI_DIR) ? env.VISION_SCREEN_AI_DIR : null;
  const base = join(home, "Library", "Application Support", "Google", "Chrome", "screen_ai");
  let versions: string[];
  try {
    versions = readdirSync(base).filter((name) => /^\d+(\.\d+)*$/.test(name) && hasLibrary(join(base, name)));
  } catch {
    return null;
  }
  const highest = versions.sort(compareVersions).at(-1);
  return highest === undefined ? null : join(base, highest);
}

// Le lecteur n'est proposé que s'il peut tourner : programme de remplacement désigné, ou macOS avec
// le programme compilé et le composant téléchargé par Chrome.
export function screenAiAvailable(): boolean {
  if (process.env.VISION_SCREEN_AI_OCR) return true;
  return process.platform === "darwin" && existsSync(BINARY) && screenAiComponentDir() !== null;
}

export function readWithScreenAi(image: Buffer, signal: AbortSignal): Promise<string> {
  // VISION_SCREEN_AI_OCR désigne un autre programme de même usage : image sur l'entrée, texte en sortie.
  const override = process.env.VISION_SCREEN_AI_OCR;
  if (!override && process.platform !== "darwin") {
    throw new ProviderError("provider", "Le lecteur Screen AI n'est pris en charge que sur macOS pour l'instant : choisissez un modèle lecteur.");
  }
  if (!override && existsSync(BINARY) && screenAiComponentDir() === null) throw new ProviderError("provider", HOW_TO_GET);
  return new Promise((resolve, reject) => {
    // L'image passe par l'entrée standard : aucune copie de la page n'est écrite sur disque.
    const child = execFile(override || BINARY, [], { signal, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const { code, signal: killed } = error as { code?: string | number; signal?: string | null };
      // Arrêt par un signal sans message : la bibliothèque de Chrome a planté (version incompatible).
      const fallback = killed ? `le programme s'est arrêté brutalement (${killed}) ; la version du composant est peut-être incompatible` : "la lecture a échoué";
      let message = `Screen AI : ${abbreviate(stderr.trim() || fallback)}`;
      if (code === "ENOENT") message = "Le lecteur Screen AI n'est pas compilé. Lancez : npm run build:screen-ai";
      else if (code === COMPONENT_MISSING) message = HOW_TO_GET;
      else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") message = "Screen AI : sortie trop longue, la lecture est abandonnée.";
      reject(new ProviderError("provider", message));
    });
    child.stdin?.on("error", () => {}); // le programme peut finir avant d'avoir tout lu
    child.stdin?.end(image);
  });
}
