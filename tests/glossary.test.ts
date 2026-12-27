// Glossaire d'un profil : validation au chargement, choix des termes utiles à un texte, section jointe à
// la consigne d'une traduction, péremption quand une entrée appliquée change. Données fictives.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applicableGlossary, renderGlossary, unsetGlossary } from "../src/profiles/glossary.ts";
import { loadProfiles, renderTransformPrompt } from "../src/profiles/index.ts";
import { createFence } from "../src/shared/fence.ts";
import { openStore } from "../src/store/index.ts";
import type { GlossaryEntry, Profile } from "../src/types.ts";

const GLOSSARY: GlossaryEntry[] = [
  { source: "отряд", targets: { fr: "troupe", en: "troop" } },
  { source: "волчата", targets: { fr: "louveteaux", en: "wolf cubs" }, note: "branche cadette" },
  { source: "Старший Русский Скаут", targets: { en: "Chief Russian Scout" } },
  { source: "будь готов", targets: { fr: "Sois prêt", en: "Be Prepared" } },
  { source: "дружина", targets: {} },
];

describe("termes utiles à un texte", () => {
  const sources = (language: string, text: string) => applicableGlossary(GLOSSARY, language, text).map((line) => line.source);

  test("seuls les termes présents dans le texte, sans tenir compte de la casse, avec leurs formes fléchies simples", () => {
    assert.deepEqual(sources("fr", "Начальникам ОТРЯДОВ собрать волчат к девяти часам."), ["отряд", "волчата"]);
    assert.deepEqual(sources("fr", "В отряде, с отрядами, об отряде."), ["отряд"]);
    assert.deepEqual(sources("en", "Приказ Старшего Русского Скаута: будьте готовы!"), ["Старший Русский Скаут", "будь готов"]);
    assert.deepEqual(sources("fr", "Текст без терминов."), []);
  });

  test("un mot plus long qui commence de même n'est pas le terme ; un terme au milieu d'un mot non plus", () => {
    assert.deepEqual(sources("fr", "Отрядообразование и подотряд."), []);
    assert.deepEqual(sources("en", "Старший брат русского скаута."), [], "les mots d'un terme composé se suivent");
  });

  test("terme présent sans équivalent fixé dans la langue : signalé à part, jamais joint à la consigne", () => {
    assert.deepEqual(unsetGlossary(GLOSSARY, "fr", "Старший Русский Скаут и дружина в отряде."), ["Старший Русский Скаут", "дружина"]);
    assert.deepEqual(unsetGlossary(GLOSSARY, "en", "Старший Русский Скаут и дружина."), ["дружина"]);
    assert.deepEqual(unsetGlossary(GLOSSARY, "fr", "Отряд."), []);
    assert.deepEqual(unsetGlossary(undefined, "fr", "Дружина."), []);
  });

  test("une entrée sans cible pour la langue n'est pas jointe", () => {
    assert.deepEqual(sources("fr", "Старший Русский Скаут и дружина."), []);
    assert.deepEqual(applicableGlossary(GLOSSARY, "en", "Старший Русский Скаут и дружина."), [{ source: "Старший Русский Скаут", target: "Chief Russian Scout" }]);
    assert.deepEqual(applicableGlossary(GLOSSARY, "fr", "Волчата."), [{ source: "волчата", target: "louveteaux", note: "branche cadette" }]);
    assert.deepEqual(applicableGlossary(undefined, "fr", "Отряд."), []);
  });
});

describe("section jointe à la consigne", () => {
  const lines = applicableGlossary(GLOSSARY, "fr", "Отряд и волчата.");

  test("une ligne par terme : source → cible, note éventuelle ; l'instruction d'emploi", () => {
    const section = renderGlossary(lines);
    assert.match(section, /^GLOSSARY/);
    assert.match(section, /whenever the source term appears/i);
    assert.match(section, /number and gender/i);
    assert.match(section, /homonym/i);
    assert.deepEqual(section.split("\n").slice(-2), ["- отряд → troupe", "- волчата → louveteaux (branche cadette)"]);
    assert.equal(renderGlossary([]), "", "aucun terme : la section est omise");
  });

  test("placée là où la consigne la demande, sinon avant le texte ; le texte reste encadré", () => {
    const fence = () => createFence(() => "<<<DATA-test>>>");
    const placed = renderTransformPrompt({ prompt: "Traduis.\n{{glossary}}\nTEXTE :\n{{text}}" }, "Отряд.", { fence: fence(), glossary: lines });
    assert.ok(placed.indexOf("GLOSSARY") < placed.indexOf("TEXTE :"));
    assert.ok(placed.indexOf("- отряд → troupe") < placed.indexOf("<<<DATA-test>>>"));
    const appended = renderTransformPrompt({ prompt: "Traduis.\n{{text}}" }, "Отряд.", { fence: fence(), glossary: lines });
    assert.ok(appended.indexOf("- отряд → troupe") < appended.indexOf("<<<DATA-test>>>"), "le glossaire est une consigne, pas une donnée du document");
    assert.equal(renderTransformPrompt({ prompt: "Traduis.\n{{glossary}}\n{{text}}" }, "Отряд.", {}).includes("{{glossary}}"), false, "sans terme, la balise disparaît");
    assert.equal(renderTransformPrompt({ prompt: "Traduis.\n{{text}}" }, "Отряд.", {}), "Traduis.\nОтряд.");
  });

  test("un texte de document qui contient la balise du glossaire ne la déclenche pas", () => {
    const prompt = renderTransformPrompt({ prompt: "Traduis.\n{{glossary}}\n{{text}}" }, "Ordre {{glossary}} et {{text}}.", { glossary: lines });
    assert.equal(prompt.split("GLOSSARY").length, 2);
    assert.ok(prompt.endsWith("Ordre {{glossary}} et {{text}}."));
  });
});

describe("glossaire déclaré par le profil", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-glossaire-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  let count = 0;
  function load(glossary: unknown, transform: Record<string, unknown> = { glossary: true, language: "fr" }, prompt = "Traduis.\n{{text}}") {
    const dir = join(root, `p${++count}`);
    mkdirSync(join(dir, "essai"), { recursive: true });
    writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify({ type: "array", items: { type: "object", properties: { n: { type: ["string", "null"] }, t: { type: "string" }, s: { type: "boolean" } } } }));
    writeFileSync(join(dir, "essai", "prompt.md"), "Lis.");
    writeFileSync(join(dir, "essai", "fr.md"), prompt);
    if (glossary !== undefined) writeFileSync(join(dir, "essai", "glossary.json"), typeof glossary === "string" ? glossary : JSON.stringify(glossary));
    writeFileSync(join(dir, "essai", "profile.json"), JSON.stringify({
      version: "1", assembly: { textField: "t", continuesField: "s", keyFields: ["n"] },
      transforms: [{ id: "fr", label: { fr: "Français" }, prompt: "fr.md", ...transform }],
    }));
    return loadProfiles(dir).get("essai")!;
  }

  test("fichier facultatif ; entrées gardées telles quelles ; la transformation dit sa langue", () => {
    assert.deepEqual(load(GLOSSARY).glossary, GLOSSARY);
    assert.equal(load(undefined).glossary, undefined);
    assert.deepEqual([load(GLOSSARY).transforms![0]!.glossary, load(GLOSSARY).transforms![0]!.language], [true, "fr"]);
  });

  test("glossaire invalide : erreur qui nomme le profil et le fichier", () => {
    const cases: unknown[] = [
      "{ pas du json", { source: "x" }, [{ targets: { fr: "x" } }], [{ source: "", targets: {} }], [{ source: "x" }], [{ source: "x", targets: [] }],
      [{ source: "x", targets: { "Français !": "y" } }], [{ source: "x", targets: { fr: "" } }], [{ source: "x", targets: { fr: 5 } }],
      [{ source: "x", targets: {}, note: 5 }], [{ source: "x", targets: {}, autre: 1 }],
      // Une valeur ne peut pas casser le gabarit de la consigne.
      [{ source: "{{text}}", targets: {} }], [{ source: "x", targets: { fr: "a}b" } }], [{ source: "x", targets: {}, note: "ligne\nsuivante" }],
      [{ source: "отряд", targets: {} }, { source: "Отряд", targets: {} }],
    ];
    for (const glossary of cases) {
      assert.throws(() => load(glossary), (error: Error) => /Profil « essai » : glossary\.json/.test(error.message), JSON.stringify(glossary));
    }
  });

  test("une transformation qui emploie le glossaire déclare sa langue cible", () => {
    assert.throws(() => load(GLOSSARY, { glossary: true }), /Profil « essai ».*\/transforms.*language/);
    assert.throws(() => load(GLOSSARY, { glossary: true, language: "Français !" }), /Profil « essai »/);
  });

  test("sorties nommées et glossaire : la consigne doit porter {{glossary}}, sinon le glossaire affiché ne serait pas appliqué", () => {
    const named = { glossary: true, language: "fr", outputs: { title: { source: "n" }, text: {} } };
    const refusal = /Profil « essai ».*sorties nommées.*glossaire.*\{\{glossary\}\}/s;
    assert.throws(() => load(GLOSSARY, named, "Traduis.\n{{output}}\n{{title}}\n{{text}}"), refusal);
    // Dans un passage réservé à une sortie, la balise disparaîtrait quand cette sortie n'est pas demandée.
    assert.throws(() => load(GLOSSARY, named, "Traduis.\n{{output}}\n{{#title}}{{glossary}}\n{{title}}\n{{/title}}{{text}}"), refusal);
    const loaded = load(GLOSSARY, named, "Traduis.\n{{glossary}}\n{{output}}\n{{title}}\n{{text}}");
    assert.match(renderTransformPrompt(loaded.transforms![0]!, { text: "Отряд." }, { glossary: [{ source: "отряд", target: "troupe" }] }), /отряд.*troupe/s);
    // Sans glossaire, la balise n'est pas exigée ; sans sorties nommées non plus : le glossaire précède alors le texte.
    assert.doesNotThrow(() => load(GLOSSARY, { outputs: named.outputs }, "Traduis.\n{{output}}\n{{title}}\n{{text}}"));
    assert.doesNotThrow(() => load(GLOSSARY, { glossary: true, language: "fr" }, "Traduis.\n{{text}}"));
  });
});

describe("traduction et glossaire dans la base", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-glossaire-base-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const profile = (glossary: GlossaryEntry[]): Profile => ({
    id: "ordres", version: "1", prompt: "Lis.", settings: {},
    schema: { type: "array", items: { type: "object", properties: { n: { type: ["string", "null"] }, t: { type: "string" }, s: { type: "boolean" } } } },
    assembly: { textField: "t", continuesField: "s", keyFields: ["n"] },
    transforms: [
      { id: "fr", label: { fr: "Français" }, prompt: "Traduis.\n{{text}}", glossary: true, language: "fr" },
      { id: "en", label: { fr: "Anglais" }, prompt: "Translate.\n{{text}}", glossary: true, language: "en" },
      { id: "nu", label: { fr: "Sans glossaire" }, prompt: "Copie.\n{{text}}" },
    ],
    glossary,
  });
  const open = (glossary: GlossaryEntry[]) => openStore(join(root, "data"), { profiles: new Map([["ordres", profile(glossary)]]) });

  test("la demande emporte les termes utiles ; modifier une entrée appliquée périme la traduction de cette langue seulement", () => {
    let store = open(GLOSSARY);
    const { documentId } = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "a.png", bytes: Buffer.from("a"), mime: "image/png" }] });
    const page = store.queue.claim()!;
    store.queue.complete(page.attemptId, { data: [{ n: "1", t: "Отряду собрать волчат.", s: false }], raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
    for (const id of ["fr", "en", "nu"]) {
      assert.equal(store.blocks.request(documentId, "j1-s1", id, { provider: "faux" }), "queued");
      const task = store.queue.claimTransform()!;
      assert.deepEqual(task.glossary?.map((line) => line.target), id === "fr" ? ["troupe", "louveteaux"] : id === "en" ? ["troop", "wolf cubs"] : undefined, id);
      store.queue.completeTransform(task.id, { text: `résultat ${id}`, provider: "faux", model: "m", durationMs: 1, sourceSha256: task.sourceSha256, uncertain: false });
    }
    const transforms = () => Object.fromEntries(store.blocks.list(documentId)!.blocks[0]!.transforms.map((transform) => [transform.id, transform]));
    assert.deepEqual(Object.values(transforms()).map((transform) => transform.state), ["done", "done", "done"]);
    // Les termes joints à la traduction sont rendus avec elle, pour le relecteur.
    assert.deepEqual(transforms().fr!.glossary, [{ source: "отряд", target: "troupe" }, { source: "волчата", target: "louveteaux", note: "branche cadette" }]);
    assert.equal(transforms().nu!.glossary, undefined);
    assert.equal(transforms().fr!.glossaryUnset, undefined);
    store.close();

    // Une entrée absente du texte change : rien ne périme.
    store = open(GLOSSARY.map((entry) => (entry.source === "будь готов" ? { ...entry, targets: { fr: "Toujours prêt", en: "Be Prepared" } } : entry)));
    assert.deepEqual(Object.values(transforms()).map((transform) => transform.state), ["done", "done", "done"]);
    store.close();

    // Une entrée appliquée change en français : seule la traduction française périme.
    store = open(GLOSSARY.map((entry) => (entry.source === "отряд" ? { ...entry, targets: { fr: "détachement", en: "troop" } } : entry)));
    assert.deepEqual(Object.values(transforms()).map((transform) => transform.state), ["stale", "done", "done"]);
    assert.equal(transforms().fr!.glossary, undefined, "périmée : les termes montrés ne seraient plus ceux de ce résultat");
    store.close();
  });
});

describe("glossaire de départ du profil prikaz", () => {
  const prikaz = () => loadProfiles(join(import.meta.dirname, "..", "profiles")).get("prikaz")!;

  test("court ; les termes tranchés par l'utilisateur tels quels, les autres à valider ; aucune cible vide", () => {
    const { glossary, transforms } = prikaz();
    assert.ok(glossary && glossary.length >= 10 && glossary.length <= 40, String(glossary?.length));
    const entry = (source: string) => glossary.find((candidate) => candidate.source === source)!;
    assert.deepEqual(entry("скаутмастер"), { source: "скаутмастер", variants: ["скаутмастор"], targets: { fr: "scoutmestre", en: "scoutmaster" } });
    // Chaque graphie tranchée est portée par une entrée, comme terme ou comme variante, et rend l'équivalent décidé dans les deux langues.
    const rendered = (spelling: string, language: string) => applicableGlossary(glossary, language, `${spelling}.`).find((line) => line.source === spelling)?.target;
    const both = (spelling: string) => [rendered(spelling, "fr"), rendered(spelling, "en")];
    assert.deepEqual(entry("Старший Русский Скаут"), { source: "Старший Русский Скаут", targets: { fr: "Grand Chef Scout russe", en: "Chief Russian Scout" }, note: "anglais à valider" });
    // Unités : le découpage suit « Scouting for Boys ».
    assert.deepEqual(entry("звено"), { source: "звено", targets: { fr: "patrouille", en: "patrol" } });
    assert.deepEqual(entry("отряд"), { source: "отряд", targets: { fr: "troupe", en: "troop" } });
    assert.deepEqual(entry("отдел").targets, { fr: "section", en: "section" });
    assert.match(entry("отдел").note!, /à valider.*branche territoriale.*pas une branche d'âge/);
    assert.deepEqual(entry("дружина").targets, { fr: "groupe", en: "group" });
    assert.match(entry("дружина").note!, /anglais à valider.*plusieurs troupes.*группа/);
    assert.deepEqual(entry("волчата"), { source: "волчата", targets: { fr: "louveteaux", en: "wolf cubs" }, note: "anglais à valider" });
    assert.deepEqual(entry("птенчики").targets, { fr: "petites ailes" });
    assert.deepEqual(entry("герль-гайд"), { source: "герль-гайд", variants: ["герл-гайд"], targets: { fr: "guides", en: "girl-guides" } });
    for (const spelling of ["герль-гайд", "герл-гайд"]) assert.deepEqual(both(spelling), ["guides", "girl-guides"], spelling);
    assert.deepEqual(applicableGlossary(glossary, "fr", "Герль-гайды и герл-гайдов.").map((line) => line.target), ["guides", "guides"]);
    // Le recueil écrit aussi « скаутмастор » : la variante porte les mêmes équivalents, sinon le terme n'est pas joint.
    assert.deepEqual(applicableGlossary(glossary, "fr", "Старые скауты и скаутмасторы.").map((line) => line.target), ["scout", "scoutmestre"]);
    // « старший » devant un grade est « senior » (abrégé « sen. »), jamais « principal » ni « supérieur ».
    const targets = (text: string) => applicableGlossary(glossary, "fr", text).map((line) => line.target);
    assert.ok(targets("Приказ старшего скаутмастера.").includes("scoutmestre senior"));
    assert.ok(targets("Ст. скаутмастор Н. Иванов").includes("scoutmestre sen."));
    assert.deepEqual(targets("во главе с старшим скаутом."), ["scout", "Chef Scout"]);
    assert.ok(!targets("старшие скаутмастеры").includes("Chef Scout"));
    for (const spelling of ["скаутмастер", "скаутмастор"]) assert.deepEqual(both(spelling), ["scoutmestre", "scoutmaster"], spelling);
    for (const spelling of ["старший скаутмастер", "старший скаутмастор"]) assert.deepEqual(both(spelling), ["scoutmestre senior", "senior scoutmaster"], spelling);
    for (const spelling of ["ст. скаутмастер", "ст. скаутмастор"]) assert.deepEqual(both(spelling), ["scoutmestre sen.", "sen. scoutmaster"], spelling);
    // La devise et sa réponse se rendent de même dans chaque langue : « Toujours prêt », « Be Prepared ».
    assert.deepEqual(entry("будь готов"), { source: "будь готов", targets: { fr: "Toujours prêt", en: "Be Prepared" }, note: "devise scoute" });
    assert.deepEqual(entry("всегда готов"), { source: "всегда готов", targets: { fr: "Toujours prêt", en: "Be Prepared" }, note: "réponse à la devise" });
    for (const spelling of ["будь готов", "всегда готов"]) assert.deepEqual(both(spelling), ["Toujours prêt", "Be Prepared"], spelling);
    // Les routiers et la Route : toutes les formes déclinées, l'orthographe ancienne, la forme composée ; « роверинг »
    // n'est pas pris pour « ровер » suivi d'une terminaison.
    assert.deepEqual(both("ровер"), ["routier", "rover-scout"]);
    assert.deepEqual(both("ровер-скаут"), ["routier", "rover-scout"]);
    assert.deepEqual(both("роверинг"), ["la Route", "Rovering"]);
    for (const form of ["ровер", "ровера", "роверу", "ровером", "ровере", "роверы", "роверов", "роверам", "роверами", "роверах", "РОВЕРА", "роверъ", "роверовъ", "роверамъ", "роверахъ"]) assert.deepEqual(targets(form), ["routier"], form);
    for (const form of ["роверинг", "Роверинг", "роверинга", "роверингу", "роверингом", "роверинге", "роверингъ"]) assert.deepEqual(targets(form), ["la Route"], form);
    assert.deepEqual(targets("Цель Роверинга — братство; роверы избирают предводителя."), ["routier", "la Route"]);
    assert.deepEqual(targets("Роверинг и ровер."), ["routier", "la Route"]);
    assert.ok(!targets("Ровер-скауты собрались.").includes("la Route"));
    const decided = ["скаутмастер", "скаутмастор", "старший скаутмастер", "старший скаутмастор", "ст. скаутмастер", "ст. скаутмастор", "старший скаут", "герль-гайд", "герл-гайд", "звено", "отряд", "патруль", "будь готов", "всегда готов", "ровер", "ровер-скаут", "роверинг"];
    const carried = glossary.flatMap((item) => [item.source, ...(item.variants ?? [])]);
    for (const spelling of decided) assert.equal(carried.filter((candidate) => candidate === spelling).length, 1, spelling);
    for (const item of glossary) {
      if (!decided.includes(item.source)) assert.match(item.note ?? "", /à valider|à décider/, item.source);
      for (const target of Object.values(item.targets)) assert.ok(target.trim() !== "", item.source);
    }
    // Hiérarchie : отдел (section) → дружины (groupes) → отряды (troupes) → патрули ou звенья (patrouilles).
    assert.deepEqual(entry("патруль"), { source: "патруль", targets: { fr: "patrouille", en: "patrol" }, note: "synonyme de звено dans ce recueil" });
    for (const source of ["скаут", "скаутмастер", "волчата", "отряд", "звено", "будь готов"]) assert.ok(glossary.some((entry) => entry.source === source), source);
    assert.deepEqual(transforms!.map((transform) => [transform.id, transform.glossary ?? false, transform.language]),
      [["fr", true, "fr"], ["en", true, "en"]]);
    const lines = applicableGlossary(glossary, "en", "Приказ Старшего Русского Скаута. Будь готов!");
    for (const target of ["scout", "Chief Russian Scout", "Be Prepared"]) assert.ok(lines.some((line) => line.target === target), target);
    for (const transform of transforms!) assert.match(transform.prompt, /\{\{glossary\}\}/, transform.id);
  });
});

describe("deux entrées reconnaissent le même mot : la graphie la plus proche l'emporte", () => {
  const entry = (source: string, fr: string) => ({ source, targets: { fr } });
  const sent = (glossary: Parameters<typeof applicableGlossary>[0], text: string) => applicableGlossary(glossary, "fr", text).map((line) => line.target);
  test("le mot exact n'est jamais masqué par un terme plus long qui ne l'atteint que par sa terminaison", () => {
    const law = [entry("суд", "tribunal"), entry("судья", "juge")];
    assert.deepEqual(sent(law, "Суд чести"), ["tribunal"]);
    assert.deepEqual(sent(law, "судья"), ["juge"]);
    // À égale distance, rien ne tranche : les deux lignes partent, le modèle choisit d'après le texte.
    assert.deepEqual(sent(law, "суда"), ["tribunal", "juge"]);
    assert.deepEqual(sent([entry("сбор", "réunion"), entry("сборы", "préparatifs")], "сбор"), ["réunion"]);
    assert.deepEqual(sent([entry("ровер", "routier"), entry("роверинг", "la Route")], "роверинг"), ["la Route"]);
  });

  test("un terme composé ne tait pas le terme simple qu'il contient", () => {
    const units = [entry("отряд", "troupe"), { source: "отряд волчат", targets: { en: "cub pack" } }];
    assert.deepEqual(sent(units, "Отряд волчат собрался."), ["troupe"]);
  });
});

test("un glossaire de graphies presque identiques et un long texte : reconnaissance sans garder chaque passage", () => {
  // 600 graphies de même motif sur 100 000 passages : la version qui gardait tout épuisait la mémoire.
  const same = Array.from({ length: 24 }, (_unused, k) => Array.from({ length: k + 2 }, (_none, i) => `${"-".repeat(i)}а${"-".repeat(k + 1 - i)}`)).flat().slice(0, 300);
  const glossary: GlossaryEntry[] = same.map((source) => ({ source, targets: { fr: "x" } }));
  assert.equal(applicableGlossary(glossary, "fr", "а ".repeat(100_000)).length, same.length);
  // Un terme toujours masqué : tout le texte est parcouru, sans rien retenir.
  assert.deepEqual(applicableGlossary([{ source: "ровер", targets: { fr: "routier" } }, { source: "роверинг", targets: { fr: "la Route" } }], "fr", "роверинг ".repeat(100_000)).map((line) => line.target), ["la Route"]);
});
