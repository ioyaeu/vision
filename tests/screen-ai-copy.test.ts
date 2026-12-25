// Copie locale du composant Screen AI : essais sur un faux composant fabriqué dans un dossier
// temporaire. Le vrai profil de Chrome n'est jamais lu ici.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { screenAiComponentDir } from "../src/providers/screen-ai.ts";
import { CopyError, copyScreenAi, main } from "../tools/screen-ai-copy.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIBRARY = "libchromescreenai.so";

let dir: string, source: string, target: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vision-screen-ai-copy-"));
  source = join(dir, "profil", "screen_ai");
  target = join(dir, "vendor", "screen-ai");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function component(version: string, library: string | null = `bibliothèque ${version}`): string {
  const base = join(source, version);
  mkdirSync(join(base, "modeles", "ocr"), { recursive: true });
  if (library !== null) writeFileSync(join(base, LIBRARY), library);
  writeFileSync(join(base, "manifest.json"), `{"version":"${version}"}`);
  writeFileSync(join(base, "modeles", "ocr", "poids.bin"), Buffer.alloc(2048, 7));
  return base;
}

function run(args: string[]): { code: number; out: string; err: string } {
  const out: string[] = [], err: string[] = [];
  const code = main(args, { source, target, stdout: (text) => out.push(text), stderr: (text) => err.push(text) });
  return { code, out: out.join(""), err: err.join("") };
}

test("copie fidèle de la version la plus haute, fichiers et sous-dossiers", () => {
  component("153.8");
  component("153.10");
  component("154.0", null); // téléchargement incomplet : ignoré
  const result = copyScreenAi({ source, target });
  assert.equal(result.version, "153.10");
  assert.equal(result.directory, join(target, "153.10"));
  assert.equal(result.files, 3);
  assert.equal(result.bytes, Buffer.byteLength("bibliothèque 153.10") + Buffer.byteLength('{"version":"153.10"}') + 2048);
  assert.equal(readFileSync(join(target, "153.10", LIBRARY), "utf8"), "bibliothèque 153.10");
  assert.deepEqual(readFileSync(join(target, "153.10", "modeles", "ocr", "poids.bin")), Buffer.alloc(2048, 7));
  assert.deepEqual(readdirSync(target), ["153.10"], "ni autre version ni dossier de travail");
  // La copie est celle que le lecteur trouve ensuite, sans Chrome.
  assert.equal(screenAiComponentDir({ env: {}, home: join(dir, "sans-chrome"), vendor: target }), join(target, "153.10"));
});

test("une version déjà copiée n'est pas remplacée sans --force", () => {
  component("153.10");
  assert.equal(run([]).code, 0);
  writeFileSync(join(source, "153.10", LIBRARY), "bibliothèque changée");
  const again = run([]);
  assert.equal(again.code, 0);
  assert.match(again.out + again.err, /déjà copiée/);
  assert.match(again.out + again.err, /--force/);
  assert.equal(readFileSync(join(target, "153.10", LIBRARY), "utf8"), "bibliothèque 153.10");
  const forced = run(["--force"]);
  assert.equal(forced.code, 0);
  assert.equal(readFileSync(join(target, "153.10", LIBRARY), "utf8"), "bibliothèque changée");
  assert.deepEqual(readdirSync(target), ["153.10"]);
});

test("la version et la taille copiées sont affichées", () => {
  component("153.10");
  const result = run([]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /153\.10/);
  assert.match(result.out, /\d+(,\d+)? (octets|ko|Mo)/);
  assert.match(result.out, /3 fichiers/);
});

test("composant absent : erreur claire, avec la marche à suivre dans Chrome", () => {
  for (const prepare of [() => {}, () => mkdirSync(source, { recursive: true }), () => component("154.0", null)]) {
    prepare();
    const result = run([]);
    assert.equal(result.code, 1);
    assert.match(result.err, /chrome:\/\/components/);
    assert.match(result.err, /Screen AI/);
    assert.match(result.err, /Rechercher des mises à jour/);
    assert.equal(existsSync(target) && readdirSync(target).length > 0, false, "rien n'est copié");
  }
  assert.throws(() => copyScreenAi({ source, target }), CopyError);
});

test("le dossier donné en argument remplace le profil de Chrome : dossier des versions ou version seule", () => {
  component("153.8");
  component("153.10");
  const other = join(dir, "ailleurs");
  assert.equal(main([join(source, "153.8")], { source: join(dir, "absent"), target: other, stdout: () => {}, stderr: () => {} }), 0);
  assert.deepEqual(readdirSync(other), ["153.8"]);
  assert.equal(main([source], { source: join(dir, "absent"), target: other, stdout: () => {}, stderr: () => {} }), 0);
  assert.deepEqual(readdirSync(other).sort(), ["153.10", "153.8"]);
  assert.equal(run(["--inconnu"]).code, 2);
});

test("aucun lien n'est suivi hors du dossier source", () => {
  const base = component("153.10");
  const secret = join(dir, "secret.txt");
  writeFileSync(secret, "HORS DU COMPOSANT");
  mkdirSync(join(dir, "dehors"));
  writeFileSync(join(dir, "dehors", "fichier.txt"), "HORS DU COMPOSANT");
  symlinkSync(secret, join(base, "lien-fichier"));
  symlinkSync(join(dir, "dehors"), join(base, "lien-dossier"));
  symlinkSync("../../../secret.txt", join(base, "modeles", "lien-relatif"));
  symlinkSync("ocr/poids.bin", join(base, "modeles", "lien-interne"));
  const result = copyScreenAi({ source, target });
  const copied = join(target, "153.10");
  for (const name of ["lien-fichier", "lien-dossier", join("modeles", "lien-relatif")]) {
    assert.equal(lstatSync(join(copied, name), { throwIfNoEntry: false }), undefined, name);
  }
  assert.equal(result.skipped.length, 3);
  // Un lien qui reste dans le composant est recopié tel quel.
  assert.equal(lstatSync(join(copied, "modeles", "lien-interne")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(copied, "modeles", "lien-interne")), "ocr/poids.bin");
  const all = readdirSync(copied, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  for (const entry of all) assert.equal(readFileSync(join(entry.parentPath, entry.name)).includes("HORS DU COMPOSANT"), false);
});

test("vendor/ est ignoré par git : aucun fichier de Google ne peut être commité par mégarde", () => {
  const lines = readFileSync(join(ROOT, ".gitignore"), "utf8").split("\n").map((line) => line.trim());
  assert.ok(lines.includes("vendor/") || lines.includes("/vendor/"), "« vendor/ » manque dans .gitignore");
  // Aucune exception ne rouvre le dossier.
  assert.deepEqual(lines.filter((line) => line.startsWith("!") && line.includes("vendor")), []);
  // La commande existe et vise bien ce dossier ignoré.
  const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
  assert.equal(scripts["screen-ai:copy"], "node tools/screen-ai-copy.ts");
});

test("lancé en ligne de commande sur un faux composant, le script copie et rend 0", () => {
  component("153.10");
  const result = spawnSync(process.execPath, [join(ROOT, "tools", "screen-ai-copy.ts"), source, "--to", target], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /153\.10/);
  assert.equal(existsSync(join(target, "153.10", LIBRARY)), true);
});
