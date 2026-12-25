// Lecteur facultatif de la double passe : le texte est reconnu par la bibliothèque d'OCR « Screen AI »
// que Chrome télécharge dans le profil de l'utilisateur, au moyen d'un petit programme C compilé à
// part (tools/screen-ai-ocr.c). La bibliothèque et ses modèles appartiennent à Google : ce projet
// ne les distribue pas. Ils sont chargés depuis une copie locale faite par l'utilisateur
// (vendor/screen-ai, hors git : « npm run screen-ai:copy »), sinon depuis l'endroit où Chrome les a mis.
// macOS seulement pour l'instant (Linux à venir) ; rien d'autre n'en dépend.
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProviderError, abbreviate } from "./common.ts";
import { childEnv } from "./child-env.ts";

export const SCREEN_AI = "screen-ai";

const BINARY = fileURLToPath(new URL("../../tools/bin/screen-ai-ocr", import.meta.url));
const LIBRARY = "libchromescreenai.so";
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** Code de sortie du programme quand le composant de Chrome est introuvable. */
const COMPONENT_MISSING = 3;

/** Copie locale du composant, à la racine du dépôt et ignorée par git. */
export const SCREEN_AI_VENDOR_DIR = fileURLToPath(new URL("../../vendor/screen-ai", import.meta.url));

const HOW_TO_GET =
  "Le composant Screen AI est introuvable. Deux moyens : dans Chrome, ouvrez chrome://components, cherchez « Screen AI » " +
  "et cliquez sur « Rechercher des mises à jour » ; puis, pour en garder une copie locale que Chrome ne retirera pas, " +
  "lancez « npm run screen-ai:copy ». Un autre dossier peut être désigné par VISION_SCREEN_AI_DIR.";

type Env = Record<string, string | undefined>;

/** Où chercher le composant et le programme ; chaque valeur absente prend celle du poste. */
export interface ScreenAiPlaces {
  env?: Env;
  home?: string;
  /** Dossier des copies locales (une version par sous-dossier). */
  vendor?: string;
  binary?: string;
  platform?: string;
}

// « 153.10 » est plus haute que « 153.8 » : les versions se comparent nombre par nombre.
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number), right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export const hasScreenAiLibrary = (dir: string) => existsSync(join(dir, LIBRARY));

/** Version la plus haute d'un dossier de versions, parmi celles qui contiennent la bibliothèque ; null s'il n'y en a pas. */
export function highestScreenAiVersion(base: string): string | null {
  let versions: string[];
  try {
    versions = readdirSync(base).filter((name) => /^\d+(\.\d+)*$/.test(name) && hasScreenAiLibrary(join(base, name)));
  } catch {
    return null;
  }
  return versions.sort(compareVersions).at(-1) ?? null;
}

export function chromeScreenAiDir(home: string = homedir()): string {
  return join(home, "Library", "Application Support", "Google", "Chrome", "screen_ai");
}

/**
 * Dossier du composant, dans cet ordre : celui de VISION_SCREEN_AI_DIR ; la copie locale
 * (vendor/screen-ai, version la plus haute), stable quoi que fasse Chrome ; la version la plus haute
 * du profil de Chrome. null s'il n'y en a pas, ou si le dossier désigné ne contient pas la bibliothèque.
 */
export function screenAiComponentDir(places: ScreenAiPlaces = {}): string | null {
  const chosen = (places.env ?? process.env).VISION_SCREEN_AI_DIR;
  if (chosen) return hasScreenAiLibrary(chosen) ? chosen : null;
  for (const base of [places.vendor ?? SCREEN_AI_VENDOR_DIR, chromeScreenAiDir(places.home)]) {
    const highest = highestScreenAiVersion(base);
    if (highest !== null) return join(base, highest);
  }
  return null;
}

// Le lecteur n'est proposé que s'il peut tourner : programme de remplacement désigné, ou macOS avec
// le programme compilé et le composant présent (copie locale ou profil de Chrome).
export function screenAiAvailable(places: ScreenAiPlaces = {}): boolean {
  if ((places.env ?? process.env).VISION_SCREEN_AI_OCR) return true;
  return (places.platform ?? process.platform) === "darwin" && existsSync(places.binary ?? BINARY) && screenAiComponentDir(places) !== null;
}

export function readWithScreenAi(image: Buffer, signal: AbortSignal, places: ScreenAiPlaces = {}): Promise<string> {
  const env = places.env ?? process.env;
  const binary = places.binary ?? BINARY;
  // VISION_SCREEN_AI_OCR désigne un autre programme de même usage : image sur l'entrée, texte en sortie.
  const override = env.VISION_SCREEN_AI_OCR;
  if (!override && (places.platform ?? process.platform) !== "darwin") {
    throw new ProviderError("provider", "Le lecteur Screen AI n'est pris en charge que sur macOS pour l'instant : choisissez un modèle lecteur.");
  }
  // Le dossier est résolu ici et donné au programme, qui n'a pas à connaître le dépôt ni sa copie locale.
  const component = screenAiComponentDir(places);
  if (!override && existsSync(binary) && component === null) throw new ProviderError("provider", HOW_TO_GET);
  // Environnement réduit : le programme ne reçoit que le dossier du composant, jamais une clé.
  // Le dossier désigné par VISION_SCREEN_AI_DIR lui est donné tel quel, même sans bibliothèque (programme de remplacement).
  const folder = component ?? env.VISION_SCREEN_AI_DIR;
  const environment = childEnv(folder ? { VISION_SCREEN_AI_DIR: folder } : {});
  return new Promise((resolve, reject) => {
    // L'image passe par l'entrée standard : aucune copie de la page n'est écrite sur disque.
    const child = execFile(override || binary, [], { signal, maxBuffer: MAX_OUTPUT_BYTES, env: environment }, (error, stdout, stderr) => {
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
