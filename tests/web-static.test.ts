// La page tient sous une politique de sécurité stricte : ni script ni style en ligne,
// aucune ressource externe, aucune valeur insérée comme HTML.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";

const WEB = join(import.meta.dirname, "..", "web");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}
const files = walk(WEB).filter((path) => /\.(html|css|js|json|svg)$/.test(path));
const read = (path: string) => readFileSync(path, "utf8");
const name = (path: string) => relative(WEB, path);

/** Fichiers où le motif apparaît, avec la ligne, pour un message d'échec lisible. */
function offenders(pattern: RegExp, among = files): string[] {
  return among.flatMap((path) => read(path).split("\n").flatMap((line, index) =>
    pattern.test(line) ? [`${name(path)}:${index + 1}`] : []));
}

describe("fichiers de l'interface", () => {
  test("la structure attendue existe", () => {
    for (const path of ["index.html", "assets/locales/fr.json", "assets/locales/en.json"]) {
      assert.ok(existsSync(join(WEB, path)), path);
    }
    assert.ok(files.some((path) => /assets\/css\/.+\.css$/.test(path)));
    assert.ok(files.some((path) => /assets\/js\/lib\/.+\.js$/.test(path)));
    assert.deepEqual(walk(WEB).map(name).filter((path) => path !== "index.html" && !path.startsWith("assets/")), [],
      "seuls index.html et assets/ sont servis");
  });

  test("aucune insertion de HTML", () => {
    assert.deepEqual(offenders(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|srcdoc/), []);
  });

  test("aucun code évalué", () => {
    assert.deepEqual(offenders(/\beval\s*\(|new\s+Function\b|set(?:Timeout|Interval)\s*\(\s*["'`]|javascript:/), []);
  });

  test("aucun style en ligne", () => {
    assert.deepEqual(offenders(/\sstyle\s*=|<style\b|setAttribute\(\s*["']style["']|cssText/), []);
  });

  test("aucun gestionnaire en ligne", () => {
    assert.deepEqual(offenders(/\son[a-z]+\s*=\s*["']/i, files.filter((path) => /\.(html|svg)$/.test(path))), []);
    assert.deepEqual(offenders(/setAttribute\(\s*["']on[a-z]+["']/i), []);
  });

  test("aucun script en ligne", () => {
    for (const path of files.filter((file) => file.endsWith(".html"))) {
      for (const [tag] of read(path).matchAll(/<script\b[^>]*>/g)) {
        assert.match(tag, /\ssrc="[^"]+"/, `${name(path)} : ${tag}`);
      }
      assert.doesNotMatch(read(path), /<script\b[^>]*>\s*[^\s<]/, name(path));
    }
  });

  test("aucune ressource externe", () => {
    assert.deepEqual(offenders(/(?:https?:|wss?:|ftp:)?\/\/[\w-]+\.[\w.-]+|@import|\bimport\s*\(\s*["'`](?![./])/), []);
    // Imports de modules : relatifs seulement.
    for (const path of files.filter((file) => file.endsWith(".js"))) {
      for (const [, from] of read(path).matchAll(/^\s*(?:import|export)\b[^"'\n]*?\bfrom\s+["']([^"']+)["']/gm)) {
        assert.match(from, /^\.{1,2}\//, `${name(path)} : ${from}`);
      }
    }
    // Feuilles de style : pas d'adresse absolue.
    assert.deepEqual(offenders(/url\(\s*["']?(?!["']?(?:\.|[\w-]+\/|data:))/, files.filter((path) => path.endsWith(".css"))), []);
  });

  test("index.html : liens relatifs, module principal, langue", () => {
    const html = read(join(WEB, "index.html"));
    assert.match(html, /<html[^>]*\slang="fr"/);
    assert.match(html, /<script type="module" src="assets\/js\/[\w.-]+\.js"><\/script>/);
    for (const [, target] of html.matchAll(/\s(?:src|href)="([^"]+)"/g)) {
      assert.match(target, /^(assets\/|#\/)/, target);
    }
  });

  test("la logique sans affichage ne touche pas au document", () => {
    const lib = files.filter((path) => /assets\/js\/lib\/.+\.js$/.test(path));
    assert.ok(lib.length >= 7);
    assert.deepEqual(offenders(/\b(?:document|window|localStorage|sessionStorage|navigator)(?:\.\w|\[)/, lib), []);
  });

  test("le mouvement réduit et les deux thèmes sont prévus", () => {
    const css = files.filter((path) => path.endsWith(".css")).map(read).join("\n");
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
    assert.match(css, /prefers-color-scheme:\s*dark/);
    assert.match(css, /\[data-theme="dark"\]/);
    assert.match(css, /:focus-visible/);
    assert.doesNotMatch(css, /gradient\(/);
    assert.doesNotMatch(css, /scroll-behavior:\s*smooth/);
    assert.doesNotMatch(css, /text-decoration:\s*underline/);
  });
});
