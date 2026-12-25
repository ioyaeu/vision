// Garde une copie locale du composant « Screen AI » de Chrome, hors git.
//   npm run screen-ai:copy -- [dossier] [--force] [--to <dossier>]
// Chrome peut retirer un composant dont il ne se sert plus, et une mise à jour peut en changer la
// structure : une version copiée reste stable. La copie va dans vendor/screen-ai/<version>/, que git
// ignore. Ces fichiers appartiennent à Google : ils restent sur le poste et ne se redistribuent pas.
//
// [dossier] : dossier des versions à la place de celui du profil de Chrome, ou dossier d'une version.
// --force   : remplace une version déjà copiée.
// --to      : autre destination que vendor/screen-ai.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  SCREEN_AI_VENDOR_DIR, chromeScreenAiDir, hasScreenAiLibrary, highestScreenAiVersion,
} from "../src/providers/screen-ai.ts";

const USAGE = "usage : npm run screen-ai:copy -- [dossier] [--force] [--to <dossier>]";
const VERSION = /^\d+(\.\d+)*$/;

/** Erreur à montrer telle quelle : son message dit quoi faire. */
export class CopyError extends Error {}

export interface CopyOptions {
  /** Dossier des versions (profil de Chrome par défaut), ou dossier d'une version. */
  source?: string;
  /** Dossier des copies ; vendor/screen-ai par défaut. */
  target?: string;
  force?: boolean;
}

export interface CopyResult {
  version: string;
  directory: string;
  /** false : cette version était déjà copiée et n'a pas été touchée. */
  copied: boolean;
  files: number;
  bytes: number;
  /** Liens laissés de côté parce qu'ils sortent du composant (chemins relatifs à la version). */
  skipped: string[];
}

function missing(source: string): CopyError {
  return new CopyError(
    `Composant Screen AI introuvable dans ${source}.\n`
    + "Dans Chrome, ouvrez chrome://components, cherchez « Screen AI » et cliquez sur « Rechercher des mises à jour », "
    + "puis relancez cette commande.",
  );
}

// Dossier de la version à copier : le dossier donné s'il est lui-même une version, sinon sa version la plus haute.
function locate(source: string): { version: string; directory: string } {
  if (VERSION.test(basename(source)) && hasScreenAiLibrary(source)) return { version: basename(source), directory: source };
  const version = highestScreenAiVersion(source);
  if (version === null) throw missing(source);
  return { version, directory: join(source, version) };
}

const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

// Copie fidèle : fichiers, sous-dossiers et liens internes. Un lien n'est jamais suivi ; celui qui
// désigne autre chose que le composant est laissé de côté, pour ne rien emporter d'extérieur.
function copyTree(root: string, from: string, to: string, result: CopyResult): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const source = join(from, name), target = join(to, name);
    const info = lstatSync(source);
    if (info.isSymbolicLink()) {
      const link = readlinkSync(source);
      let real: string | null = null;
      try {
        real = realpathSync(source);
      } catch {
        // lien cassé : laissé de côté
      }
      // Seul un lien relatif garde son sens une fois copié ailleurs.
      if (real !== null && inside(root, real) && !isAbsolute(link)) symlinkSync(link, target);
      else result.skipped.push(relative(root, source));
    } else if (info.isDirectory()) {
      copyTree(root, source, target, result);
    } else if (info.isFile()) {
      copyFileSync(source, target); // droits d'origine conservés
      result.files += 1;
      result.bytes += info.size;
    }
  }
}

export function copyScreenAi(options: CopyOptions = {}): CopyResult {
  const source = resolve(options.source ?? chromeScreenAiDir());
  const target = resolve(options.target ?? SCREEN_AI_VENDOR_DIR);
  if (!existsSync(source)) throw missing(source);
  const { version, directory } = locate(source);
  const destination = join(target, version);
  const result: CopyResult = { version, directory: destination, copied: false, files: 0, bytes: 0, skipped: [] };
  if (existsSync(destination) && !options.force) return result;

  // Copie dans un dossier de travail, renommé une fois complet : une copie interrompue n'est jamais
  // prise pour une version (son nom n'est pas un numéro de version).
  const partial = join(target, `.${version}.partial`);
  rmSync(partial, { recursive: true, force: true });
  try {
    copyTree(realpathSync(directory), realpathSync(directory), partial, result);
    rmSync(destination, { recursive: true, force: true });
    renameSync(partial, destination);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  result.copied = true;
  return result;
}

function size(bytes: number): string {
  const format = (value: number) => value.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  if (bytes >= 1024 * 1024) return `${format(bytes / (1024 * 1024))} Mo`;
  if (bytes >= 1024) return `${format(bytes / 1024)} ko`;
  return `${bytes} octets`;
}

export interface CopyIo extends Pick<CopyOptions, "source" | "target"> {
  stdout(text: string): void;
  stderr(text: string): void;
}

export function main(argv: string[], io: CopyIo): number {
  let values: { force?: boolean; to?: string; help?: boolean }, positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv, allowPositionals: true,
      options: { force: { type: "boolean" }, to: { type: "string" }, help: { type: "boolean", short: "h" } },
    }));
    if (positionals.length > 1) throw new Error("un seul dossier attendu");
  } catch (error) {
    io.stderr(`screen-ai:copy : ${(error as Error).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  try {
    const result = copyScreenAi({ source: positionals[0] ?? io.source, target: values.to ?? io.target, force: values.force });
    if (!result.copied) {
      io.stdout(`Screen AI ${result.version} est déjà copiée dans ${result.directory} : rien n'est remplacé (--force pour la recopier).\n`);
      return 0;
    }
    io.stdout(`Screen AI ${result.version} copiée dans ${result.directory} : ${result.files} fichiers, ${size(result.bytes)}.\n`);
    for (const path of result.skipped) io.stderr(`lien laissé de côté (il sort du composant) : ${path}\n`);
    io.stdout("Cette copie reste sur ce poste : git l'ignore, et elle ne doit pas être redistribuée.\n");
    return 0;
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    io.stderr(`screen-ai:copy : ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
