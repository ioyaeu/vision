// « On ne ramasse pas ce qui traîne » : le code ne nomme aucune variable générique de clé ou d'adresse.
// Seules les variables dédiées (VISION_*) sont lues ; ce test échoue si un nom générique revient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GENERIC = /(?<!VISION_)\b(?:GEMINI|GOOGLE|OPENAI|MISTRAL)_API_KEY\b|(?<!VISION_)\bOLLAMA_(?:URL|HOST)\b/;

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|js|json|html)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

test("aucun nom générique de variable dans le code, l'interface ni la documentation d'usage", () => {
  const found: string[] = [];
  for (const file of [...files("src"), ...files("web"), join(ROOT, "README.md"), join(ROOT, ".env.example")]) {
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      if (GENERIC.test(line)) found.push(`${file.slice(ROOT.length)}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("les fournisseurs distants ne lisent pas l'environnement du processus", () => {
  // La clé vient de l'appelant, qui la résout en un seul endroit (réglages, sinon variable VISION_*).
  for (const name of ["cloud.ts", "gemini.ts", "openai.ts", "mistral.ts", "models.ts", "common.ts", "http.ts"]) {
    assert.doesNotMatch(readFileSync(join(ROOT, "src", "providers", name), "utf8"), /process\.env/, name);
  }
});
