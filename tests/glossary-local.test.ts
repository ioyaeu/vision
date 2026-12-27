// Glossaire effectif d'un profil : fichier du profil et entrées locales de l'utilisateur fusionnés,
// variantes de graphie, essai de reconnaissance, conséquence d'une modification sur les traductions
// gardées, migration de la base. Données fictives.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";
import { applicableGlossary, entryIssues, glossaryErrors, matchGlossary, mergeGlossary, patternCacheSize, renderGlossary, unsetGlossary } from "../src/profiles/glossary.ts";
import { openStore } from "../src/store/index.ts";
import type { GlossaryEntry, LocalGlossaryEntry, Profile } from "../src/types.ts";

const BASE: GlossaryEntry[] = [
  { source: "инструктор", variants: ["инструктар"], targets: { fr: "chef de troupe", en: "troop leader" } },
  { source: "палатка", targets: { fr: "grande tente", en: "tent" }, note: "veillée" },
  { source: "слёт", targets: { fr: "rassemblement" } },
];

describe("variantes de graphie", () => {
  test("le terme est reconnu par l'une de ses graphies ; la ligne jointe cite la graphie rencontrée", () => {
    assert.deepEqual(applicableGlossary(BASE, "fr", "Приказ инструктарам и у палатки."), [
      { source: "инструктар", target: "chef de troupe" }, { source: "палатка", target: "grande tente", note: "veillée" },
    ]);
    assert.deepEqual(applicableGlossary(BASE, "fr", "Инструктор пришёл.").map((line) => line.source), ["инструктор"]);
    // Les deux graphies dans le même texte : une ligne chacune, la source d'abord.
    assert.deepEqual(applicableGlossary(BASE, "en", "Инструктор и инструктар.").map((line) => `${line.source}=${line.target}`), ["инструктор=troop leader", "инструктар=troop leader"]);
    assert.match(renderGlossary(applicableGlossary(BASE, "fr", "Инструктару.")), /- инструктар → chef de troupe$/);
  });

  test("sans équivalent fixé dans la langue : la graphie rencontrée est signalée, jamais jointe", () => {
    const glossary: GlossaryEntry[] = [{ source: "слёт", variants: ["слет"], targets: { fr: "rassemblement" } }];
    assert.deepEqual(unsetGlossary(glossary, "en", "На слете."), ["слет"]);
    assert.deepEqual(applicableGlossary(glossary, "en", "На слете."), []);
  });

  test("une entrée fusionnée en variantes joint les mêmes lignes, dans le même ordre, que deux entrées voisines", () => {
    const split: GlossaryEntry[] = [
      { source: "инструктор", targets: { fr: "chef de troupe" } }, { source: "инструктар", targets: { fr: "chef de troupe" } },
      { source: "старший инструктор", targets: { fr: "chef de troupe senior" } }, { source: "старший инструктар", targets: { fr: "chef de troupe senior" } },
    ];
    const merged: GlossaryEntry[] = [
      { source: "инструктор", variants: ["инструктар"], targets: { fr: "chef de troupe" } },
      { source: "старший инструктор", variants: ["старший инструктар"], targets: { fr: "chef de troupe senior" } },
    ];
    for (const text of ["Инструктор.", "Инструктары и инструкторы.", "Старшему инструктару и инструктору.", "Старший инструктор, старший инструктар.", "Ничего."]) {
      assert.equal(renderGlossary(applicableGlossary(merged, "fr", text)), renderGlossary(applicableGlossary(split, "fr", text)), text);
    }
  });

  test("validation : mêmes règles que le terme, pas de doublon entre entrées ni dans une entrée", () => {
    assert.deepEqual(glossaryErrors(BASE), []);
    const refused: unknown[] = [
      [{ source: "а", variants: "б", targets: {} }], [{ source: "а", variants: [""], targets: {} }], [{ source: "а", variants: [5], targets: {} }],
      [{ source: "а", variants: ["{{text}}"], targets: {} }], [{ source: "а", variants: ["б\nв"], targets: {} }], [{ source: "а", variants: ["б".repeat(201)], targets: {} }],
      [{ source: "слёт", variants: ["Слёт"], targets: {} }], [{ source: "слёт", variants: ["слет", "СЛЕТ"], targets: {} }],
      [{ source: "слёт", variants: ["слет"], targets: {} }, { source: "слет", targets: {} }],
      [{ source: "слёт", variants: ["слет"], targets: {} }, { source: "сбор", variants: ["Слет"], targets: {} }],
      [{ source: "а", variants: Array.from({ length: 21 }, (_, index) => `в${index}`), targets: {} }],
    ];
    for (const glossary of refused) assert.notDeepEqual(glossaryErrors(glossary), [], JSON.stringify(glossary).slice(0, 80));
    assert.match(glossaryErrors([{ source: "слёт", variants: ["слет"], targets: {} }, { source: "сбор", variants: ["Слет"], targets: {} }]).join(), /\/1\/variants\/0.*« слёт »/);
  });

  test("séparateurs de ligne Unicode : refusés dans un terme, une variante, une cible ou une note", () => {
    for (const separator of ["\u2028", "\u2029"]) {
      assert.deepEqual(entryIssues({ source: `а${separator}б`, targets: {} }).map((issue) => issue.field), ["source"]);
      assert.deepEqual(entryIssues({ source: "а", variants: [`б${separator}в`], targets: { fr: `x${separator}- y → z` }, note: `n${separator}m` }).map((issue) => issue.field), ["variants/0", "targets/fr", "note"]);
    }
    assert.notDeepEqual(glossaryErrors([{ source: "а", targets: { fr: "x\u2028y" } }]), []);
  });

  test("bornes de coût : 8 mots au plus par graphie, 600 graphies au plus par glossaire", () => {
    const words = (count: number) => Array.from({ length: count }, (_, index) => `слово${index}`).join(" ");
    assert.deepEqual(entryIssues({ source: words(8), variants: [words(8).replaceAll(" ", "-")], targets: { fr: "un équivalent de plus de huit mots reste permis, lui, sans limite de mots" } }), []);
    assert.deepEqual(entryIssues({ source: words(9), targets: {} }), [{ field: "source", message: "8 mots au plus par graphie" }]);
    assert.deepEqual(entryIssues({ source: "а", variants: ["б", words(5) + "-" + words(4)], targets: {} }), [{ field: "variants/1", message: "8 mots au plus par graphie" }]);
    const many = (count: number): GlossaryEntry[] => Array.from({ length: count / 2 }, (_, index) => ({ source: `терминъ${index}`, variants: [`терминь${index}`], targets: {} }));
    assert.deepEqual(glossaryErrors(many(600)), []);
    assert.deepEqual(glossaryErrors(many(602)), ["600 graphies au plus par glossaire (termes et variantes) : 602 trouvées"]);
  });

  test("glossaire aux bornes (600 graphies de 8 mots, texte de 20 000 caractères) : temps et mémoire raisonnables", () => {
    const letters = "абвгдежзиклмнопрстуфхцчшщэюя";
    // Mot de 24 lettres propre à son rang (le rang écrit en base 28, puis un remplissage qui en dépend).
    const word = (seed: number) => Array.from({ length: 24 }, (_, index) => letters[index < 4 ? Math.floor(seed / 28 ** index) % 28 : (seed + index * (seed % 5 + 1)) % 28]).join("");
    const spelling = (seed: number) => Array.from({ length: 8 }, (_, index) => word(seed * 8 + index)).join(" ");
    const glossary: GlossaryEntry[] = Array.from({ length: 30 }, (_, entry) => ({
      source: spelling(entry * 20), variants: Array.from({ length: 19 }, (_, variant) => spelling(entry * 20 + variant + 1)), targets: { fr: `terme ${entry}` },
    }));
    assert.deepEqual(glossaryErrors(glossary), []);
    assert.equal(glossary.reduce((sum, entry) => sum + 1 + entry.variants!.length, 0), 600);
    assert.ok(glossary.every((entry) => [entry.source, ...entry.variants!].every((term) => term.length <= 200)));
    // Texte qui ressemble aux termes sans en contenir, puis deux termes réels à la fin.
    let text = "";
    for (let seed = 5000; text.length < 19_500; seed += 1) text += `${word(seed)} `;
    text = `${text.slice(0, 19_500)} ${glossary[29]!.variants![18]} и ${glossary[0]!.source}.`;
    assert.ok(text.length > 19_500 && text.length <= 20_000, String(text.length));
    globalThis.gc?.();
    const heap = process.memoryUsage().heapUsed;
    const start = performance.now();
    const lines = applicableGlossary(glossary, "fr", text);
    const matches = matchGlossary(glossary, text);
    const elapsed = performance.now() - start;
    const grown = (process.memoryUsage().heapUsed - heap) / 1024 / 1024;
    assert.deepEqual(lines.map((line) => line.target), ["terme 0", "terme 29"]);
    assert.equal(matches.length, 2);
    console.log(`glossaire aux bornes : ${elapsed.toFixed(0)} ms, tas ${grown.toFixed(1)} Mo de plus`);
    // Garde contre un coût qui s'emballe ou un arrêt du processus, pas mesure de vitesse : la suite tourne en
    // parallèle et ce premier passage prend de 2 à 6 s selon la charge de la machine.
    assert.ok(elapsed < 30_000, `${elapsed} ms`);
    assert.ok(grown < 400, `${grown} Mo`);
  });

  test("cache des motifs plafonné : au-delà de 2000 graphies vues, les plus anciennes sont oubliées, la reconnaissance reste juste", () => {
    for (let index = 0; index < 2050; index += 1) matchGlossary([{ source: `кэшъ${index}`, targets: {} }], "текст");
    assert.ok(patternCacheSize() <= 2000, String(patternCacheSize()));
    assert.deepEqual(matchGlossary([{ source: "кэшъ0", targets: {} }], "Вот кэшъ0.").map((match) => match.text), ["кэшъ0"]);
  });

  test("le glossaire du profil prikaz tient dans les bornes", () => {
    const prikaz = JSON.parse(readFileSync(new URL("../profiles/prikaz/glossary.json", import.meta.url), "utf8"));
    assert.deepEqual(glossaryErrors(prikaz), []);
  });

  test("une entrée seule : chaque refus désigne son champ", () => {
    assert.deepEqual(entryIssues({ source: "слёт", variants: ["слет"], targets: { fr: "rassemblement" }, note: "été" }), []);
    const fields = (entry: unknown) => entryIssues(entry).map((issue) => issue.field);
    assert.deepEqual(fields({ source: " ", targets: {} }), ["source"]);
    assert.deepEqual(fields({ source: "а", variants: ["б", "в}"], targets: { fr: "x{", en: "ok" }, note: "n\u0007" }), ["variants/1", "targets/fr", "note"]);
    assert.deepEqual(fields({ source: "а", targets: { "pas une langue": "x" } }), ["targets"]);
    assert.deepEqual(fields("texte"), [""]);
    for (const issue of entryIssues({ source: "а", variants: ["в}"], targets: {} })) assert.match(issue.message, /accolade/);
  });
});

describe("fusion du fichier du profil et des entrées locales", () => {
  const local = (source: string, entry: Omit<GlossaryEntry, "source"> | null, disabled = false): LocalGlossaryEntry =>
    ({ source, entry: entry === null ? null : { source, ...entry }, disabled });
  const origins = (merged: ReturnType<typeof mergeGlossary>) => merged.rows.map((row) => `${row.source}:${row.origin}`);

  test("sans entrée locale : le glossaire du profil, tel quel", () => {
    const merged = mergeGlossary(BASE, []);
    assert.deepEqual(merged.effective, BASE);
    assert.deepEqual(origins(merged), ["инструктор:profile", "палатка:profile", "слёт:profile"]);
    assert.deepEqual(mergeGlossary(undefined, []).effective, []);
  });

  test("même terme, casse ignorée : l'entrée locale remplace celle du fichier, à sa place ; les autres s'ajoutent à la suite", () => {
    const merged = mergeGlossary(BASE, [
      local("поход", { targets: { fr: "sortie" } }),
      local("Палатка", { targets: { fr: "tente", en: "tent" } }),
    ]);
    assert.deepEqual(merged.effective.map((entry) => [entry.source, entry.targets.fr]), [["инструктор", "chef de troupe"], ["Палатка", "tente"], ["слёт", "rassemblement"], ["поход", "sortie"]]);
    assert.equal(merged.effective[1]!.note, undefined, "l'entrée locale remplace l'entrée entière, note comprise");
    assert.deepEqual(origins(merged), ["инструктор:profile", "Палатка:modified", "слёт:profile", "поход:local"]);
    assert.deepEqual(merged.rows[1]!.profile, BASE[1], "la valeur du profil reste montrée, pour y revenir");
    assert.equal(merged.rows[3]!.profile, undefined);
  });

  test("désactivation : l'entrée du fichier, modifiée ou locale sort du glossaire effectif et reste listée", () => {
    const merged = mergeGlossary(BASE, [local("инструктор", null, true), local("палатка", { targets: { fr: "tente" } }, true), local("поход", { targets: { fr: "sortie" } }, true)]);
    assert.deepEqual(merged.effective.map((entry) => entry.source), ["слёт"]);
    assert.deepEqual(origins(merged), ["инструктор:disabled", "палатка:disabled", "слёт:profile", "поход:disabled"]);
    assert.deepEqual(merged.rows[0]!.targets, BASE[0]!.targets, "désactivée sans être modifiée : c'est la valeur du profil qui est montrée");
    assert.deepEqual([merged.rows[0]!.overridden, merged.rows[1]!.overridden, merged.rows[3]!.overridden], [false, true, true]);
    assert.deepEqual(merged.rows[1]!.targets, { fr: "tente" });
  });

  test("une désactivation dont l'entrée a quitté le fichier ne produit rien", () => {
    const merged = mergeGlossary(BASE, [local("ушедший", null, true)]);
    assert.deepEqual(merged.effective, BASE);
    assert.equal(merged.rows.length, 3);
  });

  test("le fichier a changé et heurte une entrée locale : la graphie locale l'emporte, le heurt est nommé", () => {
    // Une variante du fichier est aussi le terme d'une entrée locale : la variante est retirée.
    const variant = mergeGlossary(BASE, [local("инструктар", { targets: { fr: "guide" } })]);
    assert.deepEqual(variant.effective[0], { source: "инструктор", targets: { fr: "chef de troupe", en: "troop leader" } });
    assert.deepEqual(variant.conflicts, [{ term: "инструктар", kept: "инструктар", dropped: "инструктор" }]);
    assert.deepEqual(applicableGlossary(variant.effective, "fr", "Инструктары.").map((line) => line.target), ["guide"]);
    // Le terme même d'une entrée du fichier est une variante locale : l'entrée du fichier est écartée.
    const source = mergeGlossary(BASE, [local("шатёр", { variants: ["палатка"], targets: { fr: "tente" } })]);
    assert.deepEqual(source.effective.map((entry) => entry.source), ["инструктор", "слёт", "шатёр"]);
    assert.deepEqual(source.conflicts, [{ term: "палатка", kept: "шатёр", dropped: "палатка" }]);
    assert.deepEqual(glossaryErrors(source.effective), [], "le glossaire effectif reste valide");
  });
});

describe("essai de reconnaissance", () => {
  test("entrées reconnues dans une phrase, graphie trouvée et passage du texte", () => {
    assert.deepEqual(matchGlossary(BASE, "ИНСТРУКТАРАМ собраться у палатки ; слёта не будет."), [
      { source: "инструктор", found: "инструктар", text: "инструктарам" },
      { source: "палатка", found: "палатка", text: "палатки" },
      { source: "слёт", found: "слёт", text: "слёта" },
    ]);
    assert.deepEqual(matchGlossary(BASE, "Палаточный и подинструктор."), [], "ni mot plus long, ni milieu de mot");
    assert.deepEqual(matchGlossary(undefined, "Палатка."), []);
  });
});

const profile = (glossary?: GlossaryEntry[]): Profile => ({
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "array", items: { type: "object", properties: { n: { type: ["string", "null"] }, t: { type: "string" }, s: { type: "boolean" } } } },
  assembly: { textField: "t", continuesField: "s", keyFields: ["n"] },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "Traduis.\n{{text}}", glossary: true, language: "fr" },
    { id: "en", label: { fr: "Anglais" }, prompt: "Translate.\n{{text}}", glossary: true, language: "en" },
    { id: "nu", label: { fr: "Sans glossaire" }, prompt: "Copie.\n{{text}}" },
  ],
  ...(glossary && { glossary }),
});
const autre: Profile = { id: "autre", version: "1", prompt: "Lis.", settings: {}, schema: { type: "object" } };

describe("glossaire local dans la base", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-glossaire-local-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  let count = 0;
  const fresh = () => join(root, `d${++count}`);
  const open = (dir: string, glossary: GlossaryEntry[] | undefined = BASE) => openStore(dir, { profiles: new Map([["ordres", profile(glossary)], ["autre", autre]]) });

  /** Un document d'un bloc par texte donné, traduit par chaque transformation. */
  function translated(store: ReturnType<typeof open>, texts: string[]) {
    const { documentId } = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: `p${++count}.png`, bytes: Buffer.from(`image ${count}`), mime: "image/png" }] });
    const page = store.queue.claim()!;
    store.queue.complete(page.attemptId, { data: texts.map((t, index) => ({ n: String(index + 1), t, s: false })), raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
    const blocks = store.blocks.list(documentId)!.blocks;
    for (const block of blocks) {
      for (const id of ["fr", "en", "nu"]) {
        assert.equal(store.blocks.request(documentId, block.id, id, { provider: "faux" }), "queued");
        const task = store.queue.claimTransform()!;
        store.queue.completeTransform(task.id, { text: `résultat ${id}`, provider: "faux", model: "m", durationMs: 1, sourceSha256: task.sourceSha256, uncertain: false });
      }
    }
    return documentId;
  }
  const states = (store: ReturnType<typeof open>, documentId: number) =>
    store.blocks.list(documentId)!.blocks.map((block) => block.transforms.map((transform) => transform.state).join(","));

  test("vue : entrées du profil, langues des transformations qui emploient le glossaire ; profil inconnu : rien", () => {
    const store = open(fresh());
    const view = store.glossary.view("ordres")!;
    assert.deepEqual(view.languages, ["fr", "en"]);
    assert.deepEqual(view.entries.map((row) => [row.source, row.origin]), [["инструктор", "profile"], ["палатка", "profile"], ["слёт", "profile"]]);
    assert.deepEqual(view.conflicts, []);
    assert.deepEqual(store.glossary.effective("ordres"), BASE);
    assert.equal(store.glossary.view("inconnu"), null);
    assert.deepEqual(store.glossary.view("autre"), { profileId: "autre", languages: [], entries: [], conflicts: [] });
    store.close();
  });

  test("ajouter, modifier, désactiver, réactiver, supprimer : le glossaire effectif suit, la base le garde", () => {
    const dir = fresh();
    let store = open(dir);
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche" } }), { ok: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "Палатка", targets: { fr: "tente", en: "tent" } }, replaces: "палатка" }), { ok: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "disable", source: "слёт" }), { ok: true });
    store.close();
    store = open(dir);
    assert.deepEqual(store.glossary.effective("ordres"), [
      BASE[0], { source: "Палатка", targets: { fr: "tente", en: "tent" } }, { source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche" },
    ]);
    assert.deepEqual(store.glossary.view("ordres")!.entries.map((row) => row.origin), ["profile", "modified", "disabled", "local"]);
    assert.deepEqual(store.glossary.effective("autre"), [], "les entrées locales sont propres à un profil");

    // Réactiver une entrée seulement désactivée la rend au profil ; désactiver puis réactiver une entrée modifiée garde la modification.
    assert.deepEqual(store.glossary.apply("ordres", { action: "enable", source: "СЛЁТ" }), { ok: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "disable", source: "палатка" }), { ok: true });
    assert.deepEqual(store.glossary.view("ordres")!.entries.map((row) => row.origin), ["profile", "disabled", "profile", "local"]);
    assert.deepEqual(store.glossary.apply("ordres", { action: "enable", source: "палатка" }), { ok: true });
    assert.equal(store.glossary.effective("ordres")[1]!.targets.fr, "tente");

    // Supprimer l'entrée locale : la valeur du profil revient ; une entrée seulement locale disparaît.
    assert.deepEqual(store.glossary.apply("ordres", { action: "remove", source: "палатка" }), { ok: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "remove", source: "поход" }), { ok: true });
    assert.deepEqual(store.glossary.effective("ordres"), BASE);
    assert.deepEqual(store.glossary.apply("ordres", { action: "remove", source: "поход" }), { ok: false, reason: "missing" });
    assert.deepEqual(store.glossary.apply("ordres", { action: "disable", source: "inconnu" }), { ok: false, reason: "missing" });
    assert.deepEqual(store.glossary.apply("ordres", { action: "enable", source: "инструктор" }), { ok: false, reason: "missing" });
    assert.deepEqual(store.glossary.apply("inconnu", { action: "disable", source: "слёт" }), { ok: false, reason: "missing" });
    store.close();
  });

  test("renommer une entrée locale la remplace ; une entrée du profil ne se renomme pas", () => {
    const store = open(fresh());
    store.glossary.apply("ordres", { action: "save", entry: { source: "поход", targets: { fr: "sortie" } } });
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "вылазка", targets: { fr: "sortie" } }, replaces: "ПОХОД" }), { ok: true });
    assert.deepEqual(store.glossary.effective("ordres").map((entry) => entry.source), ["инструктор", "палатка", "слёт", "вылазка"]);
    const refused = store.glossary.apply("ordres", { action: "save", entry: { source: "шатёр", targets: { fr: "tente" } }, replaces: "палатка" });
    assert.deepEqual(refused.ok === false && refused.reason === "invalid" && refused.issues.map((issue) => issue.field), ["source"]);
    store.close();
  });

  test("refus précis : valeur qui casserait la consigne, graphie déjà prise par une autre entrée ; rien n'est écrit", () => {
    const store = open(fresh());
    const fields = (entry: unknown, replaces?: string) => {
      const result = store.glossary.apply("ordres", { action: "save", entry: entry as GlossaryEntry, ...(replaces !== undefined && { replaces }) });
      return result.ok ? "accepté" : result.reason === "invalid" ? result.issues.map((issue) => issue.field).join() : result.reason;
    };
    assert.equal(fields({ source: "поход", targets: { fr: "{{text}}" } }), "targets/fr");
    assert.equal(fields({ source: "по\u0000ход", targets: {} }), "source");
    assert.equal(fields({ source: "поход", targets: { fr: "sortie" }, note: "x".repeat(201) }), "note");
    assert.equal(fields({ source: "поход", targets: { fr: "sortie" }, autre: 1 }), "");
    // « инструктар » est une variante d'une entrée du profil ; « палатка » le terme d'une autre.
    assert.equal(fields({ source: "Инструктар", targets: { fr: "guide" } }), "source");
    assert.equal(fields({ source: "шатёр", variants: ["пламя", "ПАЛАТКА"], targets: { fr: "tente" } }), "variants/1");
    const result = store.glossary.apply("ordres", { action: "save", entry: { source: "шатёр", variants: ["палатка"], targets: { fr: "tente" } } });
    assert.match(result.ok === false && result.reason === "invalid" ? result.issues[0]!.message : "", /« палатка »/);
    assert.deepEqual(store.glossary.effective("ordres"), BASE);
    // Revenir à la valeur du profil heurterait une entrée locale ajoutée depuis : refusé de même.
    assert.equal(fields({ source: "инструктор", variants: [], targets: { fr: "chef" } }, "инструктор"), "accepté");
    assert.equal(store.glossary.effective("ordres")[0]!.variants, undefined, "liste vide : pas de variante");
    assert.equal(fields({ source: "инструктар", targets: { fr: "guide" } }), "accepté");
    const back = store.glossary.apply("ordres", { action: "remove", source: "инструктор" });
    assert.match(back.ok === false && back.reason === "invalid" ? back.issues[0]!.message : "", /« инструктар »/);
    assert.equal(store.glossary.effective("ordres")[0]!.targets.fr, "chef");
    store.close();
  });

  test("le nombre de graphies reste borné : 600 au plus par profil, termes et variantes", () => {
    const store = open(fresh(), Array.from({ length: 599 }, (_, index) => ({ source: `терминъ${index}`, targets: {} })));
    const message = (result: ReturnType<typeof store.glossary.apply>) => (result.ok === false && result.reason === "invalid" ? result.issues[0]!.message : result.ok ? "accepté" : result.reason);
    assert.match(message(store.glossary.apply("ordres", { action: "save", entry: { source: "лишний", variants: ["лишняя"], targets: {} } })), /600 graphies au plus/);
    assert.equal(message(store.glossary.apply("ordres", { action: "save", entry: { source: "последний", targets: {} } })), "accepté");
    assert.match(message(store.glossary.apply("ordres", { action: "save", entry: { source: "лишний", targets: {} } })), /600 graphies au plus/);
    assert.match(message(store.glossary.apply("ordres", { action: "save", entry: { source: "терминъ7", variants: ["терминь7"], targets: {} }, replaces: "терминъ7" })), /600 graphies au plus/, "une variante de plus est une graphie de plus");
    assert.equal(message(store.glossary.apply("ordres", { action: "save", entry: { source: "терминъ7", targets: { fr: "terme" } }, replaces: "терминъ7" })), "accepté", "modifier une entrée n'en ajoute pas");
    assert.equal(store.glossary.effective("ordres").length, 600);
    store.close();
  });

  test("un glossaire hors bornes (profil chargé sans contrôle) : le glossaire effectif s'arrête à 600 graphies", () => {
    const store = open(fresh(), Array.from({ length: 700 }, (_, index) => ({ source: `терминъ${index}`, variants: [`терминь${index}`], targets: {} })));
    const effective = store.glossary.effective("ordres");
    assert.equal(effective.reduce((sum, entry) => sum + 1 + (entry.variants?.length ?? 0), 0), 600);
    assert.equal(effective.at(-1)!.source, "терминъ299");
    store.close();
  });

  test("« Ajouter » un terme déjà porté par une entrée, casse ignorée : refusé, rien n'est remplacé", () => {
    const store = open(fresh());
    const refusal = (change: Parameters<typeof store.glossary.apply>[1]) => {
      const result = store.glossary.apply("ordres", change);
      return result.ok ? "accepté" : result.reason === "invalid" ? result.issues.map((issue) => `${issue.field} : ${issue.message}`).join() : result.reason;
    };
    const EXISTS = "source : ce terme existe déjà : modifiez l'entrée existante";
    // Entrée du profil, puis entrée locale, puis entrée désactivée.
    assert.equal(refusal({ action: "save", entry: { source: "ПАЛАТКА", targets: { fr: "abri" } } }), EXISTS);
    assert.equal(refusal({ action: "save", entry: { source: "поход", targets: { fr: "sortie" } } }), "accepté");
    assert.equal(refusal({ action: "save", entry: { source: "Поход", targets: { fr: "randonnée" } } }), EXISTS);
    assert.equal(refusal({ action: "disable", source: "слёт" }), "accepté");
    assert.equal(refusal({ action: "save", entry: { source: "слёт", targets: { fr: "réunion" } } }), EXISTS);
    // Le terme est une variante d'une autre entrée : refus existant, avec le nom de l'entrée.
    assert.match(refusal({ action: "save", entry: { source: "инструктар", targets: { fr: "guide" } } }), /^source : « инструктар » est déjà une graphie de l'entrée « инструктор »/);
    assert.deepEqual(store.glossary.effective("ordres"), [BASE[0], BASE[1], { source: "поход", targets: { fr: "sortie" } }]);
    // La conséquence annoncée refuse de la même façon : rien n'est proposé à la confirmation.
    const impact = store.glossary.impact("ordres", { action: "save", entry: { source: "палатка", targets: { fr: "abri" } } });
    assert.equal(impact.ok === false && impact.reason === "invalid" && impact.issues[0]!.field, "source");

    // Modification explicite de cette entrée-là : acceptée ; d'une entrée qui n'existe pas : introuvable.
    assert.equal(refusal({ action: "save", entry: { source: "палатка", targets: { fr: "abri" } }, replaces: "Палатка" }), "accepté");
    assert.equal(refusal({ action: "save", entry: { source: "поход", targets: { fr: "randonnée" } }, replaces: "поход" }), "accepté");
    assert.equal(refusal({ action: "save", entry: { source: "вожак", targets: { fr: "meneur" } }, replaces: "вожак" }), "missing");
    assert.deepEqual(store.glossary.view("ordres")!.entries.map((row) => [row.source, row.origin, row.targets.fr]), [
      ["инструктор", "profile", "chef de troupe"], ["палатка", "modified", "abri"], ["слёт", "disabled", "rassemblement"], ["поход", "local", "randonnée"],
    ]);
    store.close();
  });

  test("renommer une entrée locale vers le terme d'une autre : refusé, rien n'est supprimé", () => {
    const store = open(fresh());
    store.glossary.apply("ordres", { action: "save", entry: { source: "поход", targets: { fr: "sortie" } } });
    store.glossary.apply("ordres", { action: "save", entry: { source: "вылазка", targets: { fr: "raid" } } });
    for (const taken of ["ВЫЛАЗКА", "палатка"]) {
      const result = store.glossary.apply("ordres", { action: "save", entry: { source: taken, targets: { fr: "autre" } }, replaces: "поход" });
      assert.deepEqual(result, { ok: false, reason: "invalid", issues: [{ field: "source", message: "ce terme existe déjà : modifiez l'entrée existante" }] }, taken);
    }
    assert.deepEqual(store.glossary.effective("ordres"), [...BASE, { source: "поход", targets: { fr: "sortie" } }, { source: "вылазка", targets: { fr: "raid" } }]);
    // Changer seulement la casse du terme reste un renommage permis.
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "Поход", targets: { fr: "sortie" } }, replaces: "поход" }), { ok: true });
    store.close();
  });

  test("une entrée enregistrée est active : une désactivation orpheline ne la touche pas ; modifier une entrée désactivée la garde telle sur demande", () => {
    const dir = fresh();
    // Le profil portait « костёр », désactivé ici ; son fichier a depuis retiré ce terme.
    let store = open(dir, [...BASE, { source: "костёр", targets: { fr: "feu" } }]);
    assert.deepEqual(store.glossary.apply("ordres", { action: "disable", source: "костёр" }), { ok: true });
    store.close();
    store = open(dir);
    assert.deepEqual(store.glossary.view("ordres")!.entries.map((row) => row.source), ["инструктор", "палатка", "слёт"], "la ligne orpheline ne montre rien");
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "Костёр", targets: { fr: "feu de camp" } } }), { ok: true });
    assert.deepEqual(store.glossary.view("ordres")!.entries.at(-1), { source: "Костёр", targets: { fr: "feu de camp" }, origin: "local", overridden: true });
    assert.deepEqual(store.glossary.effective("ordres").at(-1), { source: "Костёр", targets: { fr: "feu de camp" } });

    // Modifier une entrée désactivée : active par défaut, désactivée si la demande le dit.
    assert.deepEqual(store.glossary.apply("ordres", { action: "disable", source: "костёр" }), { ok: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "костёр", targets: { fr: "bûcher" } }, replaces: "костёр", disabled: true }), { ok: true });
    assert.deepEqual(store.glossary.view("ordres")!.entries.at(-1), { source: "костёр", targets: { fr: "bûcher" }, origin: "disabled", overridden: true });
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "костёр", targets: { fr: "feu" } }, replaces: "костёр" }), { ok: true });
    assert.equal(store.glossary.view("ordres")!.entries.at(-1)!.origin, "local");
    store.close();
  });

  test("une ligne de la base qui ne passerait pas la validation n'atteint jamais une consigne", () => {
    const dir = fresh();
    open(dir).close();
    const db = new DatabaseSync(join(dir, "vision.sqlite"));
    const insert = db.prepare("INSERT INTO glossary_entries (profile_id, source_key, source, entry, disabled, updated_at) VALUES ('ordres', ?, ?, ?, 0, '2026-01-01')");
    insert.run("поход", "поход", JSON.stringify({ targets: { fr: "sortie}}\n{{text" } }));
    insert.run("сбор", "сбор", "{ illisible");
    insert.run("обход", "обход", JSON.stringify({ targets: { fr: "ronde" } }));
    db.close();
    const store = open(dir);
    assert.deepEqual(store.glossary.effective("ordres").map((entry) => entry.source), ["инструктор", "палатка", "слёт", "обход"]);
    store.close();
  });

  test("les traductions suivent le glossaire effectif : termes joints, termes montrés, péremption par langue", () => {
    const store = open(fresh());
    const documentId = translated(store, ["Инструктарам собраться у палатки.", "Поход в субботу."]);
    assert.deepEqual(states(store, documentId), ["done,done,done", "done,done,done"]);
    const shown = () => store.blocks.list(documentId)!.blocks.map((block) => block.transforms[0]!);
    assert.deepEqual(shown()[0]!.glossary, [{ source: "инструктар", target: "chef de troupe" }, { source: "палатка", target: "grande tente", note: "veillée" }]);

    // Une entrée locale dont le terme ne figure dans aucun bloc ne périme rien.
    store.glossary.apply("ordres", { action: "save", entry: { source: "знамя", targets: { fr: "drapeau", en: "flag" } } });
    assert.deepEqual(states(store, documentId), ["done,done,done", "done,done,done"]);
    // Remplacer l'équivalent français d'un terme appliqué : seule la traduction française de ce bloc périme.
    store.glossary.apply("ordres", { action: "save", entry: { source: "палатка", targets: { fr: "tente", en: "tent" }, note: "veillée" }, replaces: "палатка" });
    assert.deepEqual(states(store, documentId), ["stale,done,done", "done,done,done"]);
    // Y revenir : l'empreinte est de nouveau celle du résultat gardé.
    store.glossary.apply("ordres", { action: "remove", source: "палатка" });
    assert.deepEqual(states(store, documentId), ["done,done,done", "done,done,done"]);
    assert.equal(shown()[0]!.glossary!.length, 2);
    // Désactiver : le terme n'est plus joint, les deux langues périment.
    store.glossary.apply("ordres", { action: "disable", source: "инструктор" });
    assert.deepEqual(states(store, documentId), ["stale,stale,done", "done,done,done"]);
    store.glossary.apply("ordres", { action: "enable", source: "инструктор" });
    // Ajouter un terme présent dans un bloc : la traduction de la langue fixée périme, la demande suivante l'emporte.
    store.glossary.apply("ordres", { action: "save", entry: { source: "поход", targets: { en: "hike" } } });
    assert.deepEqual(states(store, documentId), ["done,done,done", "done,stale,done"]);
    assert.deepEqual(shown()[1]!.glossaryUnset, ["поход"], "sans équivalent français : signalé, traduit librement");
    assert.equal(store.blocks.request(documentId, store.blocks.list(documentId)!.blocks[1]!.id, "en", { provider: "faux" }), "queued");
    assert.deepEqual(store.queue.claimTransform()!.glossary, [{ source: "поход", target: "hike" }]);
    store.close();
  });

  test("conséquence annoncée avant d'enregistrer : traductions à jour qui périmeraient, sans rien écrire ni relancer", () => {
    const store = open(fresh());
    const first = translated(store, ["Инструктарам собраться у палатки.", "У палатки петь."]);
    const second = translated(store, ["Палатка в полночь.", "Слёт отменён."]);
    const block = store.blocks.list(first)!.blocks[1]!;
    assert.equal(store.blocks.saveCorrection(first, block.id, "fr", { text: "Chanter au grande tente." }).outcome, "saved");

    const french = { action: "save", entry: { source: "палатка", targets: { fr: "tente", en: "tent" }, note: "veillée" }, replaces: "палатка" } as const;
    assert.deepEqual(store.glossary.impact("ordres", french), { ok: true, impact: { stale: 3, corrected: 1, documents: 2 } });
    assert.deepEqual(store.glossary.impact("ordres", { action: "disable", source: "палатка" }), { ok: true, impact: { stale: 6, corrected: 1, documents: 2 } });
    assert.deepEqual(store.glossary.impact("ordres", { action: "save", entry: { source: "знамя", targets: { fr: "drapeau" } } }), { ok: true, impact: { stale: 0, corrected: 0, documents: 0 } });
    // La note est jointe à la consigne : la changer périme aussi.
    assert.deepEqual(store.glossary.impact("ordres", { action: "save", entry: { source: "слёт", targets: { fr: "rassemblement" }, note: "grand" }, replaces: "слёт" }), { ok: true, impact: { stale: 1, corrected: 0, documents: 1 } });
    // Une variante absente des textes ne change aucune consigne.
    assert.deepEqual(store.glossary.impact("ordres", { action: "save", entry: { ...BASE[1]!, variants: ["шалаш"] }, replaces: "палатка" }), { ok: true, impact: { stale: 0, corrected: 0, documents: 0 } });
    assert.deepEqual(store.glossary.impact("ordres", { action: "save", entry: { source: "x{", targets: {} } }).ok, false);
    assert.deepEqual(store.glossary.impact("ordres", { action: "remove", source: "палатка" }), { ok: false, reason: "missing" });

    // Rien n'a été écrit ni mis en file.
    assert.deepEqual(store.glossary.effective("ordres"), BASE);
    assert.deepEqual([...states(store, first), ...states(store, second)], ["done,done,done", "done,done,done", "done,done,done", "done,done,done"]);
    assert.equal(store.queue.claimTransform(), null);

    // Une traduction déjà périmée n'est pas comptée une seconde fois.
    store.glossary.apply("ordres", french);
    assert.deepEqual(store.glossary.impact("ordres", { action: "disable", source: "палатка" }), { ok: true, impact: { stale: 3, corrected: 0, documents: 2 } });
    assert.equal(store.queue.claimTransform(), null, "enregistrer ne relance rien");
    store.close();
  });

  test("essai de reconnaissance sur le glossaire effectif : origine de chaque entrée, entrées désactivées comprises", () => {
    const store = open(fresh());
    store.glossary.apply("ordres", { action: "save", entry: { source: "поход", variants: ["походъ"], targets: { en: "hike" } } });
    store.glossary.apply("ordres", { action: "disable", source: "слёт" });
    assert.deepEqual(store.glossary.match("ordres", "Инструктары въ походѣ после слёта."), [
      { source: "инструктор", found: "инструктар", text: "инструктары", origin: "profile", targets: BASE[0]!.targets },
      { source: "слёт", found: "слёт", text: "слёта", origin: "disabled", targets: { fr: "rassemblement" } },
      { source: "поход", found: "поход", text: "походѣ", origin: "local", targets: { en: "hike" } },
    ]);
    assert.equal(store.glossary.match("inconnu", "Слёт."), null);
    store.close();
  });
});

describe("migration vers la version 13", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-glossaire-migration-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const profiles = new Map([["ordres", profile(BASE)]]);
  const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

  test("base de version 12 : la table est ajoutée, les traductions gardées restent à jour ; rouvrir ne change rien", () => {
    const dir = join(root, "v12");
    mkdirSync(dir);
    let store = openStore(dir, { profiles });
    const { documentId } = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "a.png", bytes: Buffer.from("a"), mime: "image/png" }] });
    const page = store.queue.claim()!;
    store.queue.complete(page.attemptId, { data: [{ n: "1", t: "Инструктарам у палатки.", s: false }], raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
    store.blocks.request(documentId, "j1-s1", "fr", { provider: "faux" });
    const task = store.queue.claimTransform()!;
    store.queue.completeTransform(task.id, { text: "Aux chefs.", provider: "faux", model: "m", durationMs: 1, sourceSha256: task.sourceSha256, uncertain: false });
    store.close();

    let db = new DatabaseSync(join(dir, "vision.sqlite"));
    db.exec("DROP TABLE glossary_entries; PRAGMA user_version = 12");
    db.close();
    store = openStore(dir, { profiles });
    assert.equal(store.blocks.list(documentId)!.blocks[0]!.transforms[0]!.state, "done");
    assert.deepEqual(store.glossary.apply("ordres", { action: "save", entry: { source: "поход", targets: { fr: "sortie" } } }), { ok: true });
    store.close();
    db = new DatabaseSync(join(dir, "vision.sqlite"));
    assert.equal(version(db), 15);
    db.close();

    // Idempotente : rouvrir garde les entrées ; une base à jour dont la version a été perdue se rouvre sans erreur.
    store = openStore(dir, { profiles });
    assert.equal(store.glossary.effective("ordres").at(-1)!.source, "поход");
    store.close();
    db = new DatabaseSync(join(dir, "vision.sqlite"));
    db.exec("PRAGMA user_version = 12");
    db.close();
    store = openStore(dir, { profiles });
    assert.equal(store.glossary.effective("ordres").at(-1)!.source, "поход");
    store.close();
    db = new DatabaseSync(join(dir, "vision.sqlite"));
    assert.equal(version(db), 15);
    db.close();
  });
});

test("essai de reconnaissance : une entrée désactivée ne cache pas celle que la traduction emploiera", () => {
  const dir = mkdtempSync(join(tmpdir(), "vision-match-"));
  try {
    const profile = { id: "ordres", version: "1.0.0", name: "Ordres", schema: {}, prompt: "", labels: {}, transforms: {}, glossary: [
      { source: "ровер", targets: { fr: "routier" } }, { source: "роверинг", targets: { fr: "la Route" } },
    ] } as unknown as Profile;
    const store = openStore(dir, { profiles: new Map([["ordres", profile]]) } as never);
    assert.deepEqual(store.glossary.match("ordres", "Роверинг")!.map((match) => match.source), ["роверинг"]);
    assert.equal(store.glossary.apply("ordres", { action: "disable", source: "роверинг" }).ok, true);
    assert.deepEqual(store.glossary.match("ordres", "Роверинг")!.map((match) => [match.source, match.origin]), [["ровер", "profile"], ["роверинг", "disabled"]]);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
