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

// Survol d'un bouton dans un conteneur (carte, boîte modale, outil) : une règle « conteneur .btn:hover »
// pèse autant ou plus que « .btn--primary:hover ». Si elle fixe un fond sans écarter les variantes, le
// bouton principal perd sa couleur au survol : texte blanc sur fond presque blanc en thème clair.
describe("survol des boutons", () => {
  const VARIANTS = ["btn--primary", "btn--destructive", "btn--quiet", "btn--trash", "btn--rerun"];
  const sheets = files.filter((path) => path.endsWith(".css"));
  /** Règles d'une feuille : sélecteurs et déclarations, commentaires retirés ; les blocs @media sont aplatis. */
  function rules(css: string): { selectors: string[]; body: string }[] {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selectors: selector!.split(",").map((part) => part.trim()).filter((part) => part !== "" && !part.startsWith("@")), body: body!,
    }));
  }
  const setsBackground = (body: string) => /(^|;|\s)background(-color)?\s*:/.test(body);
  /** Sélecteur qui vise tout bouton survolé dans un conteneur : le dernier élément est « .btn » nu, avec « :hover ». */
  const generic = (selector: string) => {
    const last = selector.split(/\s+|>/).at(-1) ?? "";
    return selector.trim().split(/\s+|>/).length > 1 && /^\.btn(?![\w-])/.test(last) && last.includes(":hover") && !/\.btn--/.test(last.replace(/:not\([^)]*\)/g, ""));
  };

  test("aucune règle « conteneur .btn:hover » ne fixe un fond sans écarter les variantes", () => {
    const found: string[] = [];
    for (const path of sheets) {
      for (const { selectors, body } of rules(read(path))) {
        if (!setsBackground(body)) continue;
        for (const selector of selectors.filter(generic)) {
          const missing = VARIANTS.filter((variant) => !selector.includes(`:not(.${variant})`));
          if (missing.length > 0) found.push(`${name(path)} : « ${selector} » n'écarte pas ${missing.join(", ")}`);
        }
      }
    }
    assert.deepEqual(found, []);
  });

  test("le contrôle reconnaît le défaut d'origine et la forme corrigée", () => {
    const check = (css: string) => rules(css).flatMap(({ selectors, body }) => (setsBackground(body) ? selectors.filter(generic) : []))
      .filter((selector) => VARIANTS.some((variant) => !selector.includes(`:not(.${variant})`)));
    assert.deepEqual(check(".confirm .btn:hover { background: var(--elevated); }"), [".confirm .btn:hover"]);
    assert.deepEqual(check(".prep .btn:hover,\n.x > .btn:hover:not(:disabled) { color: red; background-color: #fff }").length, 2);
    assert.deepEqual(check(`.confirm .btn${VARIANTS.map((variant) => `:not(.${variant})`).join("")}:hover { background: var(--elevated); }`), []);
    assert.deepEqual(check(".btn:hover { background: var(--surface); } .confirm .btn--primary:hover { background: blue; } .confirm .btn:hover { color: red; }"), []);
  });

  test("le bouton principal et le bouton destructif gardent leur couleur de survol, où qu'ils soient", () => {
    const css = sheets.map(read).join("\n");
    assert.match(css, /\.btn--primary:hover[^{]*\{[^}]*background:\s*var\(--accent-hover\)/);
    assert.match(css, /\.btn--destructive:hover[^{]*\{[^}]*background:\s*#A61F16/);
  });
});
