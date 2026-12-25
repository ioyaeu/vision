import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { loadProfiles, renderPrompt, validateData } from "../src/profiles/index.ts";
import type { Profile } from "../src/types.ts";

// Profil fictif, sans rapport avec un profil livré.
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "array",
  items: {
    type: "object",
    properties: {
      titre: { type: ["string", "null"] },
      couleur: { enum: ["bleu", "rouge", null] },
    },
    required: ["titre", "couleur"],
    additionalProperties: false,
  },
};

const PROMPT = [
  "Début.",
  "{{#existing}}",
  "Déjà vus : {{existing}}",
  "{{/existing}}",
  "{{#previous}}",
  "Page précédente : {{previous}}",
  "{{/previous}}",
  "Fin.",
  "",
].join("\n");

interface Files { schema?: unknown; prompt?: string | null; manifest?: unknown; labels?: unknown }

function makeProfiles(t: TestContext, profiles: Record<string, Files>): string {
  const root = mkdtempSync(join(tmpdir(), "vision-profiles-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [id, files] of Object.entries(profiles)) {
    const dir = join(root, id);
    mkdirSync(dir);
    const { schema = SCHEMA, prompt = PROMPT, manifest = { version: "1.0.0" } } = files;
    const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
    writeFileSync(join(dir, "schema.json"), text(schema));
    if (prompt !== null) writeFileSync(join(dir, "prompt.md"), prompt);
    writeFileSync(join(dir, "profile.json"), text(manifest));
    if (files.labels !== undefined) writeFileSync(join(dir, "labels.json"), text(files.labels));
  }
  return root;
}

const profile: Profile = { id: "essai", version: "1", schema: SCHEMA, prompt: PROMPT, settings: {} };

describe("loadProfiles", () => {
  test("liste un profil valide avec identifiant, version et réglages", (t) => {
    const settings = { provider: "ollama", model: "modele-fictif", timeoutMs: 1000 };
    const root = makeProfiles(t, { essai: { manifest: { version: "2.1.0", settings } } });
    const profiles = loadProfiles(root);
    assert.deepEqual([...profiles.keys()], ["essai"]);
    assert.deepEqual(profiles.get("essai"), {
      id: "essai", version: "2.1.0", schema: SCHEMA, prompt: PROMPT, settings, labels: {},
    });
  });

  test("libellés des champs par langue, lus du fichier facultatif labels.json", (t) => {
    const labels = {
      fr: { titre: { label: "Titre", help: "Tel qu'écrit sur la page." }, couleur: { label: "Couleur" } },
      en: { titre: { label: "Title" } },
    };
    const profiles = loadProfiles(makeProfiles(t, { essai: { labels }, nu: {} }));
    assert.deepEqual(profiles.get("essai")?.labels, labels);
    assert.deepEqual(profiles.get("nu")?.labels, {});
  });

  const badLabels: [string, unknown][] = [
    ["JSON illisible", "{ pas du json"], ["tableau", []], ["langue sans objet", { fr: "Titre" }],
    ["champ sans objet", { fr: { titre: "Titre" } }], ["libellé qui n'est pas un texte", { fr: { titre: { label: 3 } } }],
    ["aide qui n'est pas un texte", { fr: { titre: { label: "Titre", help: ["a"] } } }],
  ];
  for (const [name, labels] of badLabels) {
    test(`libellés refusés en nommant le profil et le fichier : ${name}`, (t) => {
      assert.throws(() => loadProfiles(makeProfiles(t, { casse: { labels } })), /casse.*labels\.json/s);
    });
  }

  test("des réglages absents donnent un objet vide ; les fichiers isolés sont ignorés", (t) => {
    const root = makeProfiles(t, { zoo: {}, abc: {} });
    writeFileSync(join(root, ".DS_Store"), "x");
    mkdirSync(join(root, ".cache"));
    const profiles = loadProfiles(root);
    assert.deepEqual([...profiles.keys()], ["abc", "zoo"]);
    assert.deepEqual(profiles.get("abc")?.settings, {});
  });

  test("accepte deux schémas de même $id et deux chargements successifs", (t) => {
    const schema = { ...SCHEMA, $id: "https://exemple.invalid/schema" };
    const root = makeProfiles(t, { a: { schema }, b: { schema } });
    assert.equal(loadProfiles(root).size, 2);
    assert.equal(loadProfiles(root).size, 2);
  });

  test("accepte le mot-clé format, annotation de JSON Schema 2020-12", (t) => {
    const schema = { type: "object", properties: { jour: { type: "string", format: "date" } } };
    const profile = loadProfiles(makeProfiles(t, { essai: { schema } })).get("essai")!;
    assert.deepEqual(validateData(profile, { jour: "en 1900" }), { ok: true, data: { jour: "en 1900" } });
  });

  const refused: [string, Files, RegExp][] = [
    ["schéma invalide", { schema: { type: "strin" } }, /casse.*schema\.json.*type/s],
    ["mot-clé mal orthographié", { schema: { type: "object", requried: [] } }, /casse.*requried/s],
    ["schéma qui n'est pas du JSON", { schema: "{ pas du json" }, /casse.*schema\.json/s],
    ["consigne absente", { prompt: null }, /casse.*prompt\.md/s],
    ["consigne vide", { prompt: "  \n" }, /casse.*prompt\.md/s],
    ["balise inconnue", { prompt: "Voici {{existnig}}" }, /casse.*\{\{existnig\}\}/s],
    ["bloc non fermé", { prompt: "{{#existing}} x" }, /casse.*\{\{#existing\}\}/s],
    ["version absente", { manifest: {} }, /casse.*version/s],
    ["réglage mal typé", { manifest: { version: "1", settings: { timeoutMs: "10" } } }, /casse.*timeoutMs/s],
    ["réglage inconnu", { manifest: { version: "1", settings: { timeout: 10 } } }, /casse.*timeout/s],
    ["clé mal orthographiée dans le manifeste", { manifest: { version: "1", setings: {} } }, /casse.*setings/s],
  ];
  for (const [label, files, expected] of refused) {
    test(`refuse le chargement et nomme le profil : ${label}`, (t) => {
      const root = makeProfiles(t, { bon: {}, casse: files });
      assert.throws(() => loadProfiles(root), expected);
    });
  }
});

describe("renderPrompt", () => {
  test("sans contexte, les blocs disparaissent avec leurs lignes", () => {
    assert.equal(renderPrompt(profile), "Début.\nFin.\n");
    for (const empty of [undefined, null, "", [], {}]) {
      assert.equal(renderPrompt(profile, { existing: empty, previous: empty }), "Début.\nFin.\n");
    }
  });

  test("chaque bloc apparaît seul avec sa valeur en JSON", () => {
    assert.equal(
      renderPrompt(profile, { existing: ["DURAND Camille"] }),
      'Début.\nDéjà vus : ["DURAND Camille"]\nFin.\n',
    );
    assert.equal(
      renderPrompt(profile, { previous: [{ titre: "Acte" }] }),
      'Début.\nPage précédente : [{"titre":"Acte"}]\nFin.\n',
    );
  });

  test("les valeurs sont insérées littéralement", () => {
    const rendered = renderPrompt(profile, { existing: ["$& {{previous}}"], previous: ["x"] });
    assert.match(rendered, /Déjà vus : \["\$& \{\{previous\}\}"\]\n/);
  });
});

describe("validateData", () => {
  test("accepte des données conformes", () => {
    const data = [{ titre: "Acte", couleur: "bleu" }];
    assert.deepEqual(validateData(profile, data), { ok: true, data });
  });

  test("normalise le vide en null et les espaces de bord, sans modifier l'entrée", () => {
    const data = [{ titre: "   ", couleur: "" }, { titre: "  Acte ", couleur: " rouge " }];
    const copy = structuredClone(data);
    assert.deepEqual(validateData(profile, data), {
      ok: true,
      data: [{ titre: null, couleur: null }, { titre: "Acte", couleur: "rouge" }],
    });
    assert.deepEqual(data, copy);
  });

  function errorsOf(data: unknown): string {
    const result = validateData(profile, data);
    assert.equal(result.ok, false);
    return result.ok ? "" : result.errors.join("\n");
  }

  test("nomme le champ inconnu, le champ manquant et le champ hors liste", () => {
    assert.match(errorsOf([{ titre: null, couleur: null, surnom: "x" }]), /surnom/);
    assert.match(errorsOf([{ titre: null }]), /couleur/);
    const errors = errorsOf([{ titre: null, couleur: "vert-fictif" }]);
    assert.match(errors, /\/0\/couleur/);
    assert.doesNotMatch(errors, /vert-fictif/);
  });

  test("signale toutes les erreurs et la racine mal typée", () => {
    const errors = errorsOf([{ titre: 1, couleur: "vert" }]);
    assert.match(errors, /titre/);
    assert.match(errors, /couleur/);
    assert.match(errorsOf({}), /array/);
  });

  test("ne laisse pas disparaître un champ nommé __proto__", () => {
    assert.match(errorsOf(JSON.parse('[{"titre":null,"couleur":null,"__proto__":{}}]')), /__proto__/);
  });
});
