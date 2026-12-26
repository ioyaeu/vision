// Écran « Glossaire » d'un profil : logique pure, puis écran monté sur un faux document (données fictives).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { entryFromForm, filterEntries, formFromEntry, glossaryHash, glossaryProfiles, issuesByField, rowActions } from "../web/assets/js/lib/glossary.js";
// @ts-expect-error doublures sans types
import { El, install, stub, t } from "./web-dom/fake-dom.mjs";

const HOSTILE = `<img src=x onerror="alert(1)">`;
const row = (source: string, extra: Record<string, unknown> = {}) => ({ source, targets: {}, origin: "profile", overridden: false, profile: { source, targets: {} }, ...extra });
const ENTRIES = [
  row("инструктор", { variants: ["инструктар"], targets: { fr: "instructeur", en: "instructor" }, profile: { source: "инструктор", variants: ["инструктар"], targets: { fr: "instructeur", en: "instructor" } } }),
  row("палатка", { targets: { fr: "abri" }, note: HOSTILE, origin: "modified", overridden: true, profile: { source: "палатка", targets: { fr: "tente" } } }),
  row("слёт", { targets: { fr: "rassemblement" }, origin: "disabled" }),
  row("поход", { targets: { en: "hike" }, origin: "local", overridden: true, profile: undefined }),
];

describe("logique de l'écran du glossaire", () => {
  test("adresse de l'écran et profils qui emploient un glossaire", () => {
    assert.equal(glossaryHash("ordres"), "#/reglages/glossaire/ordres");
    assert.equal(glossaryHash("a b/ç"), "#/reglages/glossaire/a%20b%2F%C3%A7");
    assert.deepEqual(glossaryProfiles([
      { id: "ordres", transforms: [{ id: "fr", glossary: true, language: "fr" }, { id: "nu" }] }, { id: "fiche" }, { id: "blocs", transforms: [{ id: "x" }] },
    ]).map((profile) => profile.id), ["ordres"]);
    assert.deepEqual(glossaryProfiles(undefined), []);
  });

  test("recherche : terme, variante, équivalent ou note, sans tenir compte de la casse", () => {
    const found = (query: string) => filterEntries(ENTRIES, query).map((entry) => entry.source);
    assert.deepEqual(found(""), ["инструктор", "палатка", "слёт", "поход"]);
    assert.deepEqual(found("  ИНСТРУКТАР "), ["инструктор"]);
    assert.deepEqual(found("hike"), ["поход"]);
    assert.deepEqual(found("Onerror"), ["палатка"]);
    assert.deepEqual(found("rien de tel"), []);
  });

  test("gestes offerts selon l'origine de l'entrée", () => {
    assert.deepEqual(ENTRIES.map(rowActions), [
      ["edit", "disable"], ["edit", "disable", "revert"], ["edit", "enable"], ["edit", "disable", "delete"],
    ]);
    assert.deepEqual(rowActions(row("x", { origin: "disabled", overridden: true })), ["edit", "enable", "revert"]);
    assert.deepEqual(rowActions(row("x", { origin: "disabled", overridden: true, profile: undefined })), ["edit", "enable", "delete"]);
  });

  test("formulaire : une variante par ligne ; une cible vide n'est pas envoyée (pas d'équivalent fixé)", () => {
    assert.deepEqual(formFromEntry(ENTRIES[0], ["fr", "en", "de"]), { source: "инструктор", variants: "инструктар", targets: { fr: "instructeur", en: "instructor", de: "" }, note: "" });
    assert.deepEqual(formFromEntry(null, ["fr"]), { source: "", variants: "", targets: { fr: "" }, note: "" });
    assert.deepEqual(entryFromForm({ source: " поход ", variants: " походъ \n\n вылазка\r\n", targets: { fr: " sortie ", en: "  " }, note: " " }),
      { source: "поход", variants: ["походъ", "вылазка"], targets: { fr: "sortie" } });
    assert.deepEqual(entryFromForm({ source: "а", variants: "", targets: {}, note: "n" }), { source: "а", targets: {}, note: "n" });
  });

  test("refus du service rangés par champ du formulaire", () => {
    assert.deepEqual(issuesByField([
      { field: "source", message: "a" }, { field: "variants/1", message: "b" }, { field: "variants/2", message: "c" }, { field: "targets/fr", message: "d" },
      { field: "targets", message: "e" }, { field: "", message: "f" }, { field: "note", message: "g" }, { field: 5, message: "h" }, "x",
    ], ["поход", "походъ", "вылазка"]), { source: "a", variants: "« походъ » : b\n« вылазка » : c", "targets/fr": "d", form: "e\nf", note: "g" });
    assert.deepEqual(issuesByField(undefined, []), {});
  });
});

describe("catalogues", () => {
  test("les textes de l'écran existent en français et en anglais", () => {
    const catalog = (locale: string) => JSON.parse(readFileSync(new URL(`../web/assets/locales/${locale}.json`, import.meta.url), "utf8"));
    const [fr, en] = [catalog("fr"), catalog("en")];
    const keys = Object.keys(fr).filter((key) => key.startsWith("glossary.") || key.startsWith("settings.glossaries"));
    assert.ok(keys.length > 30, String(keys.length));
    for (const key of keys) assert.equal(typeof en[key], "string", key);
    for (const key of ["blocks.glossary.edit", "glossary.origin.profile", "glossary.origin.modified", "glossary.origin.local", "glossary.origin.disabled", "glossary.impact.one", "glossary.impact.other"]) {
      assert.equal(typeof fr[key], "string", key);
    }
  });
});

const dom = install();
stub("/screens/blocks.js", ["../rerun-dialog.js"]);
dom.holdTimers();
const web = (path: string) => new URL(`../web/assets/js/${path}`, import.meta.url).href;

describe("écran du glossaire", async () => {
  const { mount } = await import(web("screens/glossary.js"));

  function setup({ entries = structuredClone(ENTRIES) as any[], impact = { stale: 0, corrected: 0, documents: 0 }, parts = ["reglages", "glossaire", "ordres"], loadFailure = null as null | Error } = {}) {
    const state = {
      entries, impact, failure: null as null | Record<string, unknown>, loadFailure,
      impacts: [] as unknown[], saved: [] as unknown[], removed: [] as unknown[], matched: [] as string[], toasts: [] as string[], titles: [] as string[],
      matches: [] as unknown[],
    };
    const view = () => ({ profileId: "ordres", languages: ["fr", "en"], entries: structuredClone(state.entries), conflicts: [] as unknown[] });
    const refuse = () => { if (state.failure) throw Object.assign(new Error("refus"), state.failure); };
    const api = {
      glossary: async () => { if (state.loadFailure) throw state.loadFailure; return view(); },
      glossaryImpact: async (_id: string, change: unknown) => { state.impacts.push(structuredClone(change)); refuse(); return state.impact; },
      saveGlossaryEntry: async (_id: string, change: any) => {
        state.saved.push(structuredClone(change));
        if (change.action === "save") state.entries.push({ ...change.entry, origin: "local", overridden: true });
        return view();
      },
      removeGlossaryEntry: async (_id: string, source: string) => { state.removed.push(source); state.entries = state.entries.filter((entry) => entry.source !== source); return view(); },
      matchGlossary: async (_id: string, text: string) => { state.matched.push(text); return { matches: state.matches }; },
      glossaryExportUrl: (id: string) => `http://127.0.0.1:1/profiles/${id}/glossary.json`,
    };
    const root = new El("main");
    const screen = mount(root, { t, api, locale: "fr", setTitle: (text: string) => state.titles.push(text), toast: (text: string) => state.toasts.push(text), navigate() {} }, { parts });
    const all = () => [...root.walk()] as any[];
    const key = (name: string) => all().find((element) => element.dataset.key === name);
    const rows = () => all().filter((element) => element.tagName === "TR" && element.dataset.source !== undefined && element.shown);
    return { state, root, screen, all, key, rows };
  }
  const cells = (tr: any) => tr.children.map((cell: any) => cell.text);

  test("tableau : terme, variantes, une colonne par langue, note, origine ; texte hostile rendu comme du texte", async () => {
    const s = setup();
    await dom.tick();
    assert.deepEqual(s.state.titles, ['glossary.title {"profile":"ordres"}']);
    const header = s.all().filter((element) => element.tagName === "TH" && element.attrs.scope === "col").map((element) => element.text);
    assert.deepEqual(header, ["glossary.column.source", "glossary.column.variants", "fr", "en", "glossary.column.note", "glossary.column.origin", "glossary.column.actions"]);
    assert.deepEqual(s.rows().map((tr) => cells(tr).slice(0, 6)), [
      ["инструктор", "инструктар", "instructeur", "instructor", "", "glossary.origin.profile"],
      ["палатка", "", "abri", "glossary.unset", HOSTILE, "glossary.origin.modified"],
      ["слёт", "", "rassemblement", "glossary.unset", "", "glossary.origin.disabled"],
      ["поход", "", "glossary.unset", "hike", "", "glossary.origin.local"],
    ]);
    assert.equal(s.all().some((element) => element.tagName === "IMG"), false);
    assert.equal(s.key("export").attrs.href, "http://127.0.0.1:1/profiles/ordres/glossary.json");
    assert.equal(s.key("export").attrs.download, "");
    s.screen.destroy();
  });

  test("recherche : filtre les lignes et dit combien sont montrées", async () => {
    const s = setup();
    await dom.tick();
    const search = s.key("search");
    search.value = "hike";
    search.fire("input");
    assert.deepEqual(s.rows().map((tr) => tr.dataset.source), ["поход"]);
    assert.equal(s.key("count").text, 'glossary.count.filtered {"shown":1,"count":4}');
    search.value = "introuvable";
    search.fire("input");
    assert.equal(s.rows().length, 0);
    assert.equal(s.key("empty").shown, true);
    s.screen.destroy();
  });

  test("ajouter : sans traduction touchée, l'entrée est enregistrée après l'annonce ; cible vide non envoyée", async () => {
    const s = setup();
    await dom.tick();
    s.key("add").fire("click");
    s.key("field-source").value = " знамя ";
    s.key("field-variants").value = "знамѧ\n";
    s.key("field-target-fr").value = "drapeau";
    s.key("form").fire("submit");
    await dom.tick();
    const change = { action: "save", entry: { source: "знамя", variants: ["знамѧ"], targets: { fr: "drapeau" } } };
    assert.deepEqual(s.state.impacts, [change], "la conséquence est demandée avant toute écriture");
    assert.deepEqual(s.state.saved, [change]);
    assert.deepEqual(s.state.toasts, ["glossary.saved.none"]);
    assert.deepEqual(s.rows().map((tr) => tr.dataset.source).at(-1), "знамя");
    assert.equal(s.key("form").shown, false, "le formulaire se referme");
    s.screen.destroy();
  });

  test("modifier une entrée appliquée : le nombre de traductions qui périmeront est dit, rien n'est écrit avant la confirmation", async () => {
    const s = setup({ impact: { stale: 3, corrected: 1, documents: 2 } });
    await dom.tick();
    s.key("edit-палатка").fire("click");
    assert.equal(s.key("field-source").value, "палатка");
    assert.equal(s.key("field-source").readOnly, true, "le terme d'une entrée du profil ne se renomme pas");
    assert.equal(s.key("field-note").value, HOSTILE);
    s.key("field-target-fr").value = "tente";
    s.key("field-note").value = "";
    s.key("form").fire("submit");
    await dom.tick();
    assert.deepEqual(s.state.saved, []);
    const confirm = s.key("confirm");
    assert.equal(confirm.shown, true);
    assert.match(confirm.text, /glossary\.impact \{"count":3,"documents":2\}/);
    assert.match(confirm.text, /glossary\.impact\.corrected \{"count":1\}/);
    assert.match(confirm.text, /glossary\.impact\.noRerun/);

    // Annuler : rien n'est écrit, la saisie reste.
    s.key("confirm-cancel").fire("click");
    assert.equal(s.key("confirm").shown, false);
    assert.deepEqual(s.state.saved, []);
    assert.equal(s.key("field-target-fr").value, "tente");

    s.key("form").fire("submit");
    await dom.tick();
    s.key("confirm-ok").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.saved, [{ action: "save", entry: { source: "палатка", targets: { fr: "tente" } } }]);
    assert.deepEqual(s.state.toasts, ['glossary.saved {"count":3}']);
    s.screen.destroy();
  });

  test("renommer une entrée locale : l'ancien terme est dit au service", async () => {
    const s = setup();
    await dom.tick();
    s.key("edit-поход").fire("click");
    assert.equal(s.key("field-source").readOnly, false);
    s.key("field-source").value = "вылазка";
    s.key("form").fire("submit");
    await dom.tick();
    assert.deepEqual(s.state.saved, [{ action: "save", entry: { source: "вылазка", targets: { en: "hike" } }, replaces: "поход" }]);
    s.screen.destroy();
  });

  test("refus du service : le message est posé sous le champ désigné, la saisie reste, rien n'est écrit", async () => {
    const s = setup();
    await dom.tick();
    s.key("add").fire("click");
    s.key("field-source").value = "инструктар";
    s.key("field-target-fr").value = "a{b";
    s.state.failure = { status: 422, code: "invalid_glossary_entry", details: [{ field: "source", message: "« инструктар » est déjà une graphie de l'entrée « инструктор »" }, { field: "targets/fr", message: "sans accolade" }] };
    s.key("form").fire("submit");
    await dom.tick();
    assert.deepEqual(s.state.saved, []);
    assert.equal(s.key("error-source").text, "« инструктар » est déjà une graphie de l'entrée « инструктор »");
    assert.equal(s.key("error-source").shown, true);
    assert.equal(s.key("field-source").attrs["aria-invalid"], "true");
    assert.equal(s.key("error-target-fr").text, "sans accolade");
    assert.equal(s.key("error-note").shown, false);
    assert.equal(s.key("field-source").value, "инструктар");
    // Corriger le champ retire son message.
    s.key("field-source").value = "вожак";
    s.key("field-source").fire("input");
    assert.equal(s.key("error-source").shown, false);
    assert.equal(s.key("field-source").attrs["aria-invalid"], undefined);
    s.screen.destroy();
  });

  test("désactiver, réactiver : même annonce ; supprimer ou revenir au profil : toujours confirmés", async () => {
    const s = setup({ impact: { stale: 2, corrected: 0, documents: 1 } });
    await dom.tick();
    s.key("disable-инструктор").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.impacts, [{ action: "disable", source: "инструктор" }]);
    assert.deepEqual(s.state.saved, []);
    s.key("confirm-ok").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.saved, [{ action: "disable", source: "инструктор" }]);

    s.state.impact = { stale: 0, corrected: 0, documents: 0 };
    s.key("enable-слёт").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.saved.at(-1), { action: "enable", source: "слёт" }, "sans traduction touchée : pas de question");

    s.key("revert-палатка").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.impacts.at(-1), { action: "remove", source: "палатка" });
    assert.deepEqual(s.state.removed, [], "revenir à la valeur du profil efface une saisie : confirmé même sans traduction touchée");
    assert.match(s.key("confirm").text, /glossary\.confirm\.revert \{"source":"палатка"\}/);
    assert.match(s.key("confirm").text, /glossary\.impact\.none/);
    s.key("confirm-ok").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.removed, ["палатка"]);

    s.key("delete-поход").fire("click");
    await dom.tick();
    assert.match(s.key("confirm").text, /glossary\.confirm\.delete \{"source":"поход"\}/);
    s.key("confirm-ok").fire("click");
    await dom.tick();
    assert.deepEqual(s.state.removed, ["палатка", "поход"]);
    assert.equal(s.rows().some((tr) => tr.dataset.source === "поход"), false);
    s.screen.destroy();
  });

  test("essai de reconnaissance : entrées reconnues, graphie trouvée et équivalents ; rien de reconnu est dit", async () => {
    const s = setup();
    await dom.tick();
    assert.equal(s.key("match-run").disabled, true, "sans phrase, rien à essayer");
    s.key("match-text").value = "Инструктары у палатки.";
    s.key("match-text").fire("input");
    s.state.matches = [
      { source: "инструктор", found: "инструктар", text: "инструктары", origin: "profile", targets: { fr: "instructeur", en: "instructor" } },
      { source: "слёт", found: "слёт", text: HOSTILE, origin: "disabled", targets: { fr: "rassemblement" } },
    ];
    s.key("match-form").fire("submit");
    await dom.tick();
    assert.deepEqual(s.state.matched, ["Инструктары у палатки."]);
    const items = s.all().filter((element) => element.tagName === "LI" && element.dataset.match !== undefined).map((element) => element.text);
    assert.equal(items.length, 2);
    assert.match(items[0], /инструктор/);
    assert.match(items[0], /glossary\.match\.found \{"found":"инструктар","text":"инструктары"\}/);
    assert.match(items[0], /fr : instructeur/);
    assert.match(items[0], /en : instructor/);
    assert.match(items[1], /glossary\.origin\.disabled/);
    assert.match(items[1], /en : glossary\.unset/);
    assert.equal(s.all().some((element) => element.tagName === "IMG"), false);

    s.state.matches = [];
    s.key("match-form").fire("submit");
    await dom.tick();
    assert.equal(s.key("match-none").shown, true);
    s.screen.destroy();
  });

  test("glossaire illisible ou profil inconnu : l'erreur est dite, aucun tableau", async () => {
    const failing = setup({ loadFailure: Object.assign(new Error("Profil introuvable."), { status: 404, code: "not_found" }) });
    await dom.tick();
    assert.ok(failing.all().some((element) => element.attrs.role === "alert" && element.shown && element.text.includes("Profil introuvable.")));
    assert.equal(failing.rows().length, 0);
    failing.screen.destroy();
  });
});

describe("accès à l'écran du glossaire", async () => {
  const { createGlossaryLinks } = await import(web("glossary-links.js"));
  const { mountBlocks } = await import(web("screens/blocks.js"));

  test("réglages : un lien par profil qui emploie un glossaire ; la section est absente sans un tel profil", async () => {
    const profiles = [{ id: "ordres", transforms: [{ id: "fr", glossary: true, language: "fr" }] }, { id: "fiche" }, { id: `a/b ${HOSTILE}`, transforms: [{ id: "en", glossary: true, language: "en" }] }];
    const section = createGlossaryLinks({ t, profiles: async () => profiles });
    assert.equal(section.element.hidden, true);
    section.load();
    await dom.tick();
    assert.equal(section.element.hidden, false);
    const links = [...section.element.walk()].filter((element: any) => element.tagName === "A");
    assert.deepEqual(links.map((link: any) => [link.attrs.href, link.text]), [
      ["#/reglages/glossaire/ordres", "ordres"], [`#/reglages/glossaire/${encodeURIComponent(`a/b ${HOSTILE}`)}`, `a/b ${HOSTILE}`],
    ]);
    const none = createGlossaryLinks({ t, profiles: async () => [{ id: "fiche" }] });
    none.load();
    await dom.tick();
    assert.equal(none.element.hidden, true);
    const failing = createGlossaryLinks({ t, profiles: async () => { throw new Error("coupure"); } });
    failing.load();
    await dom.tick();
    assert.equal(failing.element.hidden, true, "sans la liste des profils, la section reste absente");
  });

  function blocks(transforms: unknown[], shown: Record<string, unknown>) {
    const view = {
      documentId: 1, profileId: "ordres", progress: { done: 1, total: 1 }, transforms, titles: {},
      transformTargets: { fr: { provider: "ollama", model: "m", local: true } },
      blocks: [{ id: "j1-s1", title: "N° 7", text: "Инструктарам.", key: {}, parts: [], uncertain: [], transforms: [{ id: "fr", state: "done", result: { text: "Aux instructeurs.", model: "m", provider: "ollama", createdAt: "2026-01-01T00:00:00.000Z", stale: false, uncertain: false }, ...shown }] }],
    };
    const root = new El("main");
    const screen = mountBlocks(root, { t, api: { blocks: async () => structuredClone(view), blocksExportUrl: () => "x" }, locale: "fr", toast() {} }, 1);
    return { screen, key: (name: string) => [...root.walk()].find((element: any) => element.dataset.key === name) as any };
  }

  test("blocs d'un document : lien vers le glossaire du profil, dans la barre et sous les termes appliqués", async () => {
    const s = blocks([{ id: "fr", label: { fr: "Français" }, language: "fr", glossary: true }], { glossary: [{ source: "инструктар", target: "instructeur" }] });
    await dom.tick();
    assert.equal(s.key("glossary-open").attrs.href, "#/reglages/glossaire/ordres");
    assert.equal(s.key("glossary-open").shown, true);
    assert.equal(s.key("glossary-link-j1-s1-fr").attrs.href, "#/reglages/glossaire/ordres");
    assert.equal(s.key("glossary-link-j1-s1-fr").text, "blocks.glossary.edit");
    s.screen.destroy();
    // Un terme a sauté : aucun terme listé sous la traduction, le lien de la barre reste.
    const skipped = blocks([{ id: "fr", label: { fr: "Français" }, language: "fr", glossary: true }], {});
    await dom.tick();
    assert.equal(skipped.key("glossary-open").shown, true);
    assert.equal(skipped.key("glossary-link-j1-s1-fr"), undefined);
    skipped.screen.destroy();
  });

  test("profil dont aucune transformation n'emploie le glossaire : aucun lien", async () => {
    const s = blocks([{ id: "fr", label: { fr: "Français" }, language: "fr" }], {});
    await dom.tick();
    assert.equal(s.key("glossary-open").shown, false);
    s.screen.destroy();
  });
});
