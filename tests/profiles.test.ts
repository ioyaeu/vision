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
  test("réglages du contexte et champ de texte, rendus tels qu'écrits", (t) => {
    const settings = { context: { previous: false, tailChars: 2000 }, textField: "titre" };
    const profiles = loadProfiles(makeProfiles(t, {
      essai: { manifest: { version: "1", settings } },
      objet: {
        schema: { type: "object", properties: { corps: { type: "string" } } },
        manifest: { version: "1", settings: { textField: "corps", context: { tailChars: 0 } } },
      },
      balises: { prompt: "Lis.\n{{#previous_tail}}\nFin : {{previous_tail}}\n{{/previous_tail}}\n" },
    }));
    assert.deepEqual(profiles.get("essai")?.settings, settings);
    assert.deepEqual(profiles.get("objet")?.settings, { textField: "corps", context: { tailChars: 0 } });
    assert.equal(profiles.size, 3);
  });

  const badContext: [string, unknown, RegExp][] = [
    ["champ de texte inconnu du schéma", { textField: "corps" }, /casse.*profile\.json.*textField.*corps/s],
    ["champ de texte qui n'est pas un texte", { textField: "couleur" }, /casse.*profile\.json.*textField.*couleur/s],
    ["champ de texte vide", { textField: "" }, /casse.*textField/s],
    ["tailChars négatif", { context: { tailChars: -1 } }, /casse.*tailChars/s],
    ["tailChars au-delà de 2000", { context: { tailChars: 2001 } }, /casse.*tailChars/s],
    ["tailChars non entier", { context: { tailChars: 1.5 } }, /casse.*tailChars/s],
    ["previous mal typé", { context: { previous: "non" } }, /casse.*previous/s],
    ["réglage de contexte inconnu", { context: { tail: 3 } }, /casse.*tail/s],
  ];
  for (const [label, settings, expected] of badContext) {
    test(`refuse le chargement et nomme le profil : ${label}`, (t) => {
      const root = makeProfiles(t, { bon: {}, casse: { manifest: { version: "1", settings } } });
      assert.throws(() => loadProfiles(root), expected);
    });
  }

  test("refuse un champ de texte sur un schéma sans champs décrits, et une section imbriquée", (t) => {
    const noFields = makeProfiles(t, { casse: { schema: { type: "object" }, manifest: { version: "1", settings: { textField: "titre" } } } });
    assert.throws(() => loadProfiles(noFields), /casse.*textField.*titre/s);
    const nested = makeProfiles(t, { casse: { prompt: "{{#previous}}a{{#previous_tail}}b{{/previous_tail}}{{/previous}}" } });
    assert.throws(() => loadProfiles(nested), /casse.*prompt\.md.*previous_tail/s);
  });

  for (const [label, files, expected] of refused) {
    test(`refuse le chargement et nomme le profil : ${label}`, (t) => {
      const root = makeProfiles(t, { bon: {}, casse: files });
      assert.throws(() => loadProfiles(root), expected);
    });
  }
});

describe("renderPrompt", () => {
  const withTail: Profile = {
    ...profile,
    prompt: "Début.\n{{#previous}}\nPage précédente : {{previous}}\n{{/previous}}\n{{#previous_tail}}\nFin précédente : {{previous_tail}}\n{{/previous_tail}}\nFin.\n",
  };

  test("fin de la page précédente : section indépendante des données, valeur délimitée en JSON", () => {
    assert.equal(renderPrompt(withTail), "Début.\nFin.\n");
    assert.equal(renderPrompt(withTail, { previous: [], previous_tail: "" }), "Début.\nFin.\n");
    assert.equal(
      renderPrompt(withTail, { previous_tail: "il dit : « non »\net s'en" }),
      'Début.\nFin précédente : "il dit : « non »\\net s\'en"\nFin.\n',
    );
    assert.equal(
      renderPrompt(withTail, { previous: ["x"], previous_tail: "y" }),
      'Début.\nPage précédente : ["x"]\nFin précédente : "y"\nFin.\n',
    );
  });

  test("une fin de texte contenant des balises ou des motifs de remplacement est reprise telle quelle", () => {
    const hostile = "{{/previous_tail}}{{previous}} {{#previous}}{{/previous}} {{existing}} $& $1 $` \"\"\"";
    assert.equal(
      renderPrompt(withTail, { previous: ["{{previous_tail}}"], previous_tail: hostile }),
      `Début.\nPage précédente : ["{{previous_tail}}"]\nFin précédente : ${JSON.stringify(hostile)}\nFin.\n`,
    );
  });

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
