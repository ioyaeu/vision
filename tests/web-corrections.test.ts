// Mode édition d'une traduction sur l'écran des blocs : champs à corriger, brouillons, puis l'écran monté
// sur un faux document (bascule Aperçu / Modifier, enregistrement, retour au modèle, relances). Données fictives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { blockTranslationPlan, cardView } from "../web/assets/js/lib/blocks.js";
import { correctionFields, createDrafts, draftResult } from "../web/assets/js/lib/corrections.js";
// @ts-expect-error doublures sans types
import { El, install, stub, t } from "./web-dom/fake-dom.mjs";

const dom = install();
stub("/screens/blocks.js", ["../rerun-dialog.js"]);
const web = (path: string) => new URL(`../web/assets/js/${path}`, import.meta.url).href;

const FR = { id: "fr", label: { fr: "Français" }, language: "fr", outputs: { title: { source: "titre" }, text: {}, signature: { source: "signataire" } } };
const EN = { ...FR, id: "en", label: { fr: "English" }, language: "en" };
const PLAIN = { id: "resume", label: { fr: "Résumé" } };
const result = (outputs: Record<string, string>, extra: Record<string, unknown> = {}) =>
  ({ text: outputs.text ?? "", outputs, model: "m", provider: "ollama", createdAt: "2026-01-01T00:00:00.000Z", stale: false, uncertain: false, ...extra });
const MODEL = { title: "Du camp", text: "# Ordre\nLe camp ouvre *lundi*.", signature: "Le chef, N." };
const block = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, title: "N° 7", text: "Texto.", key: { numero: "7", titre: "Del campo", signataire: "El jefe, N." }, parts: [], uncertain: [],
  transforms: [{ id: "fr", state: "done", result: result(MODEL) }, { id: "en", state: "absent" }], ...overrides,
});
const view = (blocks: unknown[], overrides: Record<string, unknown> = {}) => ({
  documentId: 1, progress: { done: 1, total: 1 }, markup: "markdown", textField: "texte", endFields: { texte: "signataire" },
  transforms: [FR, EN], blocks,
  transformTargets: { fr: { provider: "ollama", model: "m", local: true }, en: { provider: "ollama", model: "m", local: true } },
  titles: {}, ...overrides,
});

describe("champs d'une correction", () => {
  test("une zone par sortie que le bloc demande, dans l'ordre déclaré ; une ligne pour un titre ou une signature", () => {
    const one = block("j1-s1");
    assert.deepEqual(correctionFields(one, FR, one.transforms[0]!.result), [
      { name: "title", value: "Du camp", line: true, main: false },
      { name: "text", value: "# Ordre\nLe camp ouvre *lundi*.", line: false, main: true },
      { name: "signature", value: "Le chef, N.", line: true, main: false },
    ]);
    // Sans titre ni signature dans le bloc : seul le texte se corrige.
    const bare = block("j1-s2", { key: { numero: "8", titre: null, signataire: " " } });
    assert.deepEqual(correctionFields(bare, FR, result({ text: "Texte." })).map((field: { name: string }) => field.name), ["text"]);
    // Une sortie demandée que le résultat n'a pas (titre apparu depuis) : un champ vide à remplir.
    assert.deepEqual(correctionFields(one, FR, result({ text: "Texte." })).map((field: { name: string; value: string }) => [field.name, field.value]),
      [["title", ""], ["text", "Texte."], ["signature", ""]]);
    // Transformation à texte seul : un champ « text ».
    assert.deepEqual(correctionFields(one, PLAIN, { text: "Résumé." }), [{ name: "text", value: "Résumé.", line: false, main: true }]);
    // Sans résultat, ou sans rien à transformer : rien à corriger.
    assert.deepEqual(correctionFields(one, FR, null), []);
    assert.deepEqual(correctionFields(block("j2-s1", { text: "", key: {} }), FR, result({ text: "x" })), []);
  });

  test("carte : corrigée à la main, modifiable hors calcul ; jamais pour une transformation retirée", () => {
    const manual = block("j1-s1", { transforms: [{ id: "fr", state: "stale", result: result(MODEL, { stale: true, manual: { at: "2026-02-03T10:00:00.000Z" } }) }] });
    const shown = cardView(view([manual]), manual, FR, new Set());
    assert.deepEqual([shown.manual, shown.editable, shown.stale], ["2026-02-03T10:00:00.000Z", true, true]);
    const plain = block("j1-s1");
    assert.deepEqual([cardView(view([plain]), plain, FR, new Set()).manual, cardView(view([plain]), plain, FR, new Set()).editable], [null, true]);
    const busy = block("j1-s1", { transforms: [{ id: "fr", state: "running", result: result(MODEL) }] });
    assert.equal(cardView(view([busy]), busy, FR, new Set()).editable, false);
    assert.equal(cardView(view([plain]), plain, EN, new Set()).editable, false, "sans résultat, rien à corriger");
    assert.equal(cardView(view([plain]), plain, { ...FR, retired: true }, new Set()).editable, false);
  });

  test("lot : une traduction corrigée à la main, périmée ou en erreur, n'est pas comptée parmi celles à relancer", () => {
    const stale = (extra = {}) => ({ id: "fr", state: "stale", result: result(MODEL, { stale: true, ...extra }) });
    const kept = block("j1-s1", { transforms: [stale({ manual: { at: "2026-02-03T10:00:00.000Z" } }), { id: "en", state: "error", result: result(MODEL, { manual: { at: "x" } }) }] });
    const free = block("j1-s2", { transforms: [stale(), { id: "en", state: "absent" }] });
    assert.deepEqual([kept, free].map((item) => blockTranslationPlan(view([kept, free]), item)), [[], ["fr", "en"]]);
  });
});

describe("brouillons", () => {
  const fields = [{ name: "title", value: "Du camp" }, { name: "text", value: "Texte." }];
  test("la saisie est gardée par carte ; « modifié » seulement si une valeur diffère ; annuler la rend", () => {
    const drafts = createDrafts();
    assert.deepEqual(drafts.open("a", fields), { title: "Du camp", text: "Texte." });
    assert.deepEqual([drafts.dirty("a"), drafts.anyDirty()], [false, false]);
    drafts.set("a", "text", "Texte corrigé.");
    assert.deepEqual([drafts.dirty("a"), drafts.dirty("b"), drafts.anyDirty()], [true, false, true]);
    // Rouverte (l'écran s'est redessiné) : la saisie est toujours là, même si le résultat affiché a changé.
    assert.deepEqual(drafts.open("a", [{ name: "title", value: "Autre" }, { name: "text", value: "Autre." }]), { title: "Du camp", text: "Texte corrigé." });
    drafts.set("a", "text", "Texte.");
    assert.equal(drafts.dirty("a"), false, "revenue à la valeur de départ");
    // Sans saisie en cours, le brouillon suit le résultat affiché.
    assert.deepEqual(drafts.open("a", [{ name: "text", value: "Nouveau." }]), { text: "Nouveau." });
    drafts.set("a", "text", "x");
    // Carte disparue : son brouillon ne retient plus l'écran.
    assert.deepEqual(drafts.dirtyKeys(), ["a"]);
    assert.deepEqual(drafts.prune((key: string) => key !== "a"), ["a"], "la saisie abandonnée est nommée");
    assert.deepEqual([drafts.anyDirty(), drafts.dirtyKeys()], [false, []]);
    drafts.open("b", fields);
    assert.deepEqual(drafts.prune(() => false), [], "un brouillon sans saisie disparaît sans rien à dire");
    drafts.open("a", [{ name: "text", value: "Nouveau." }]);
    drafts.set("a", "text", "x");
    drafts.discard("a");
    assert.deepEqual([drafts.anyDirty(), drafts.open("a", fields)], [false, { title: "Du camp", text: "Texte." }]);
  });

  test("un champ apparu depuis l'ouverture (titre à traduire) s'ajoute au brouillon sans perdre la saisie", () => {
    const drafts = createDrafts();
    drafts.open("a", [{ name: "text", value: "Texte." }]);
    drafts.set("a", "text", "Saisi.");
    assert.deepEqual(drafts.open("a", [{ name: "title", value: "" }, { name: "text", value: "Texte." }]), { title: "", text: "Saisi." });
  });

  test("aperçu d'un brouillon : le texte principal et les sorties, comme un résultat", () => {
    const shown = correctionFields(block("j1-s1"), FR, result(MODEL));
    assert.deepEqual(draftResult(shown, { title: "T", text: "Corps.", signature: "S" }, result(MODEL)),
      { ...result(MODEL), text: "Corps.", outputs: { title: "T", text: "Corps.", signature: "S" } });
    const plain = correctionFields(block("j1-s1"), PLAIN, { text: "Résumé." });
    assert.deepEqual(draftResult(plain, { text: "Corrigé." }, { text: "Résumé.", model: "m" }), { text: "Corrigé.", model: "m" });
  });
});

describe("écran des blocs : mode édition d'une traduction", async () => {
  dom.holdTimers();
  const { mountBlocks } = await import(web("screens/blocks.js"));

  function setup(first: Record<string, unknown> = {}) {
    const state = {
      blocks: [block("j1-s1", first), block("j1-s2", { title: "N° 8", transforms: [{ id: "fr", state: "done", result: result({ ...MODEL, title: "Autre titre" }) }, { id: "en", state: "absent" }] })],
      saved: [] as unknown[], removed: [] as unknown[], started: [] as unknown[], toasts: [] as string[], confirms: [] as string[], batches: [] as unknown[],
      confirm: true, failure: null as null | Record<string, unknown>, batch: { queued: [], skipped: [], manual: [] } as Record<string, unknown[]>, focused: [] as any[],
    };
    const fr = () => (state.blocks[0]!.transforms as any[])[0];
    const api = {
      blocks: async () => structuredClone(view(state.blocks)),
      blocksExportUrl: () => "x",
      saveCorrection: async (_id: number, blockId: string, transformId: string, outputs: Record<string, string>) => {
        state.saved.push({ blockId, transformId, outputs: { ...outputs } });
        if (state.failure) throw Object.assign(new Error(String(state.failure.message ?? "refus")), state.failure);
        fr().result = result(outputs, { manual: { at: "2026-02-03T10:00:00.000Z" } });
        fr().state = "done";
        return {};
      },
      removeCorrection: async (_id: number, blockId: string, transformId: string) => {
        state.removed.push({ blockId, transformId });
        fr().result = result(MODEL);
        return {};
      },
      startTransform: async (_id: number, blockId: string, transformId: string, body?: unknown) => { state.started.push({ blockId, transformId, body }); return {}; },
      cancelTransform: async () => ({}),
      translateBlocks: async (_id: number, body: unknown) => { state.batches.push(structuredClone(body)); return state.batch; },
    };
    (globalThis as any).window.confirm = (message: string) => { state.confirms.push(message); return state.confirm; };
    const rootElement = new El("main");
    const screen = mountBlocks(rootElement, { t, api, locale: "fr", toast: (message: string) => state.toasts.push(message) }, 1);
    const all = () => [...rootElement.walk()] as any[];
    const byKey = (key: string) => {
      const found = all().find((element) => element.dataset.key === key);
      if (found) found.focus = () => state.focused.push(found.dataset.key);
      return found;
    };
    const card = (blockId = "j1-s1", id = "fr") => ({
      toggle: (kind: string) => byKey(`correction-${kind}-${blockId}-${id}`),
      field: (name: string) => byKey(`edit-${blockId}-${id}-${name}`),
      error: (name: string) => byKey(`edit-error-${blockId}-${id}-${name}`),
      preview: () => byKey(`correction-view-${blockId}-${id}`),
      editor: () => byKey(`correction-form-${blockId}-${id}`),
      save: () => byKey(`correction-save-${blockId}-${id}`),
      cancel: () => byKey(`correction-cancel-${blockId}-${id}`),
      revert: () => byKey(`correction-revert-${blockId}-${id}`),
      unsaved: () => byKey(`correction-unsaved-${blockId}-${id}`),
      act: () => byKey(`act-${blockId}-${id}`),
    });
    return { state, root: rootElement, screen, card, all, byKey };
  }
  const tagsOf = (element: any) => [...element.walk()].map((child: any) => child.tagName).filter((tag: string) => tag !== "#TEXT");

  test("par défaut l'aperçu mis en forme ; Modifier montre une zone par sortie, en Markdown brut ; rien sans résultat", async () => {
    const { card, screen } = setup();
    await dom.tick();
    const fr = card();
    assert.deepEqual([fr.preview().shown, fr.editor().shown], [true, false]);
    assert.ok(tagsOf(fr.preview()).includes("H4") && tagsOf(fr.preview()).includes("EM"));
    assert.deepEqual([fr.toggle("preview").attrs["aria-pressed"], fr.toggle("edit").attrs["aria-pressed"]], ["true", "false"]);
    assert.deepEqual([fr.toggle("preview").text, fr.toggle("edit").text], ["review.markdown.preview", "review.markdown.edit"]);
    assert.equal(fr.save().shown, false, "rien à enregistrer tant que rien n'est ouvert");

    fr.toggle("edit").fire("click");
    assert.deepEqual([fr.preview().shown, fr.editor().shown], [false, true]);
    assert.deepEqual([fr.toggle("preview").attrs["aria-pressed"], fr.toggle("edit").attrs["aria-pressed"]], ["false", "true"]);
    assert.deepEqual(["title", "text", "signature"].map((name) => [fr.field(name).tagName, fr.field(name).value]),
      [["INPUT", "Du camp"], ["TEXTAREA", "# Ordre\nLe camp ouvre *lundi*."], ["INPUT", "Le chef, N."]]);
    assert.deepEqual([fr.save().shown, fr.save().disabled, fr.cancel().shown], [true, true, true], "enregistrer attend une modification");
    // L'autre bloc garde son aperçu ; la langue sans résultat n'a pas de bascule.
    assert.deepEqual([card("j1-s2").preview().shown, card("j1-s2").editor().shown], [true, false]);
    assert.equal(card("j1-s1", "en").toggle("edit"), undefined);
    assert.equal(screen.canLeave(), true);
    screen.destroy();
  });

  test("une saisie non enregistrée survit à la bascule et à un rafraîchissement ; l'aperçu la montre ; quitter prévient", async () => {
    const { card, screen, state } = setup();
    await dom.tick();
    card().toggle("edit").fire("click");
    const area = card().field("text");
    area.value = "## Ordre\nLe camp ouvre **mardi**.";
    area.fire("input");
    assert.deepEqual([card().save().disabled, card().unsaved().shown, screen.canLeave()], [false, true, false]);

    card().toggle("preview").fire("click");
    assert.deepEqual([card().preview().shown, card().editor().shown], [true, false]);
    assert.ok(tagsOf(card().preview()).includes("H5") && tagsOf(card().preview()).includes("STRONG"), "l'aperçu rend la saisie courante");
    assert.deepEqual([card().save().shown, card().unsaved().shown], [true, true], "enregistrer reste proposé depuis l'aperçu");

    // Le service rend autre chose entre-temps (un autre bloc a bougé) : l'écran se redessine, la saisie reste.
    (state.blocks[1] as any).transforms[1] = { id: "en", state: "pending" };
    await screen.reload();
    assert.equal(card().field("text").value, "## Ordre\nLe camp ouvre **mardi**.");
    assert.deepEqual([card().preview().shown, screen.canLeave()], [true, false]);

    // Annuler : la saisie est abandonnée, l'aperçu du résultat revient.
    card().toggle("edit").fire("click");
    card().cancel().fire("click");
    assert.deepEqual([card().preview().shown, card().editor().shown, screen.canLeave()], [true, false, true]);
    assert.equal(card().field("text").value, "# Ordre\nLe camp ouvre *lundi*.");
    assert.ok(tagsOf(card().preview()).includes("EM"));
    screen.destroy();
  });

  test("Enregistrer envoie toutes les sorties ; l'écran dit « corrigée à la main » et propose de revenir au modèle", async () => {
    const { card, screen, state } = setup();
    await dom.tick();
    assert.equal(card().revert(), undefined);
    card().toggle("edit").fire("click");
    card().field("title").value = "Du camp d'été";
    card().field("title").fire("input");
    card().save().fire("click");
    await dom.tick();
    assert.deepEqual(state.saved, [{ blockId: "j1-s1", transformId: "fr", outputs: { title: "Du camp d'été", text: "# Ordre\nLe camp ouvre *lundi*.", signature: "Le chef, N." } }]);
    assert.deepEqual([card().preview().shown, card().editor().shown, screen.canLeave()], [true, false, true]);
    assert.match(card().preview().parent.text, /blocks\.correction\.manual/);
    assert.equal(card().field("title").value, "Du camp d'été");

    // Revenir à la traduction du modèle : confirmation, puis retrait.
    state.confirm = false;
    card().revert().fire("click");
    await dom.tick();
    assert.deepEqual([state.removed.length, state.confirms.length], [0, 1]);
    assert.match(state.confirms[0]!, /blocks\.correction\.revertConfirm/);
    state.confirm = true;
    card().revert().fire("click");
    await dom.tick();
    assert.deepEqual(state.removed, [{ blockId: "j1-s1", transformId: "fr" }]);
    assert.equal(card().revert(), undefined);
    assert.doesNotMatch(card().preview().parent.text, /blocks\.correction\.manual/);
    screen.destroy();
  });

  test("refus du service : le champ désigné porte le message, la saisie reste ouverte et n'est pas perdue", async () => {
    const { card, screen, state } = setup();
    await dom.tick();
    card().toggle("edit").fire("click");
    card().field("title").value = "";
    card().field("title").fire("input");
    card().toggle("preview").fire("click");
    state.failure = { code: "invalid_correction", status: 400, message: "Correction refusée : « title » doit être un texte non vide.", details: { field: "title" } };
    card().save().fire("click");
    await dom.tick();
    assert.deepEqual([card().editor().shown, card().preview().shown], [true, false], "repasse en Modifier");
    assert.deepEqual([card().error("title").shown, card().error("text").shown], [true, false]);
    assert.match(card().error("title").text, /title/);
    assert.equal(card().field("title").attrs["aria-invalid"], "true");
    assert.equal(state.focused.at(-1), "edit-j1-s1-fr-title");
    assert.equal(screen.canLeave(), false);
    // Corrigé : l'erreur s'efface à la saisie.
    card().field("title").value = "Du camp";
    card().field("title").fire("input");
    assert.equal(card().error("title").shown, false);
    // Autre refus (calcul en cours) : annoncé, saisie gardée.
    card().field("text").value = "Autre.";
    card().field("text").fire("input");
    state.failure = { code: "conflict", status: 409, message: "occupé" };
    card().save().fire("click");
    await dom.tick();
    assert.equal(state.toasts.length, 1);
    assert.equal(card().field("text").value, "Autre.");
    screen.destroy();
  });

  test("traduction corrigée à la main : refaire demande confirmation et le dit au service ; périmée, elle reste modifiable", async () => {
    const manual = { transforms: [{ id: "fr", state: "stale", result: result(MODEL, { stale: true, manual: { at: "2026-02-03T10:00:00.000Z" } }) }, { id: "en", state: "absent" }] };
    const { card, screen, state } = setup(manual);
    await dom.tick();
    assert.ok(card().toggle("edit"), "périmée : toujours modifiable");
    assert.match(card().preview().parent.text, /blocks\.correction\.stale/);
    // Déclarer la correction à jour : enregistrer sans rien changer est permis quand elle est périmée.
    card().toggle("edit").fire("click");
    assert.equal(card().save().disabled, false);

    state.confirm = false;
    card().act().fire("click");
    await dom.tick();
    assert.deepEqual([state.started.length, state.confirms.length], [0, 1]);
    assert.match(state.confirms[0]!, /blocks\.correction\.replaceConfirm/);
    state.confirm = true;
    card().act().fire("click");
    await dom.tick();
    assert.deepEqual(state.started, [{ blockId: "j1-s1", transformId: "fr", body: { replaceManual: true } }]);

    // Une traduction du modèle, non corrigée : refaite sans confirmation ni paramètre.
    card("j1-s2").act().fire("click");
    await dom.tick();
    assert.deepEqual([state.started[1], state.confirms.length], [{ blockId: "j1-s2", transformId: "fr", body: undefined }, 2]);

    card().save().fire("click");
    await dom.tick();
    assert.deepEqual((state.saved[0] as any).outputs, MODEL, "réenregistrée telle quelle");
    screen.destroy();
  });

  test("relance de lot : les corrections sautées sont annoncées", async () => {
    const { screen, state, byKey } = setup();
    await dom.tick();
    state.batch = { queued: [{ blockId: "j1-s1", transformId: "en" }], skipped: [], manual: [{ blockId: "j1-s2", transformId: "fr" }] };
    byKey("translate-all").fire("click");
    await dom.tick();
    assert.equal(state.toasts.length, 2);
    assert.match(state.toasts[1]!, /blocks\.correction\.skipped \{"count":1\}/);
    assert.match(byKey("correction-skipped").text, /blocks\.correction\.skipped/);
    screen.destroy();
  });

  test("saisie en cours sur une traduction : ni la relance de la carte, ni celle du bloc, ni le lot ne la touchent ; le lot le dit", async () => {
    const stale = { transforms: [{ id: "fr", state: "stale", result: result(MODEL, { stale: true }) }, { id: "en", state: "absent" }] };
    const { card, screen, state, byKey } = setup(stale);
    await dom.tick();
    card().toggle("edit").fire("click");
    card().field("text").value = "Le camp ouvre mardi.";
    card().field("text").fire("input");
    // La carte : son bouton est désactivé, et un clic qui passerait quand même ne relance rien.
    assert.equal(card().act().disabled, true);
    card().act().fire("click");
    await dom.tick();
    assert.deepEqual(state.started, []);
    assert.match(state.toasts.at(-1)!, /blocks\.correction\.first/);

    const held = [{ blockId: "j1-s1", transformId: "fr" }];
    state.batch = { queued: [{ blockId: "j1-s1", transformId: "en" }], skipped: [], manual: [], held };
    byKey("both-j1-s1").fire("click");
    await dom.tick();
    assert.deepEqual(state.batches, [{ blockIds: ["j1-s1"], except: held }]);
    assert.match(byKey("correction-skipped").text, /blocks\.correction\.held \{"count":1\}/);
    assert.equal(byKey("correction-skipped").shown, true);
    byKey("translate-all").fire("click");
    await dom.tick();
    assert.deepEqual(state.batches[1], { includeUncertain: false, except: held });
    assert.equal(card().field("text").value, "Le camp ouvre mardi.", "la saisie est toujours là");

    // Saisie abandonnée : le lot repart sans exception.
    card().cancel().fire("click");
    state.batch = { queued: [], skipped: [], manual: [] };
    byKey("translate-all").fire("click");
    await dom.tick();
    assert.deepEqual(state.batches[2], { includeUncertain: false });
    assert.equal(byKey("correction-skipped").shown, false);
    screen.destroy();
  });

  test("« Revenir à la traduction du modèle » attend la fin de la saisie en cours, comme « Refaire »", async () => {
    const manual = { transforms: [{ id: "fr", state: "done", result: result(MODEL, { manual: { at: "2026-02-03T10:00:00.000Z" } }) }, { id: "en", state: "absent" }] };
    const { card, screen, state } = setup(manual);
    await dom.tick();
    assert.equal(card().revert().disabled, false);
    card().toggle("edit").fire("click");
    card().field("text").value = "Autre texte.";
    card().field("text").fire("input");
    assert.equal(card().revert().disabled, true);
    assert.equal(card().revert().attrs.title, "blocks.correction.first");
    card().revert().fire("click");
    await dom.tick();
    assert.deepEqual([state.removed, state.confirms], [[], []], "rien n'est retiré ni demandé pendant la saisie");
    assert.equal(card().field("text").value, "Autre texte.");
    card().cancel().fire("click");
    assert.equal(card().revert().disabled, false);
    assert.equal(card().revert().attrs.title, undefined);
    screen.destroy();
  });

  test("l'ordre change d'identité pendant une saisie : la saisie abandonnée est dite, avec le titre de l'ordre", async () => {
    const { card, screen, state } = setup();
    await dom.tick();
    card().toggle("edit").fire("click");
    card().field("text").value = "Le camp ouvre mardi.";
    card().field("text").fire("input");
    // Une carte ouverte sans saisie, sur l'autre bloc : sa disparition ne dit rien.
    card("j1-s2").toggle("edit").fire("click");
    assert.equal(screen.canLeave(), false);
    (state.blocks[0] as any).id = "j1-s9";
    (state.blocks[1] as any).id = "j1-s8";
    await screen.reload();
    assert.deepEqual(state.toasts, ['blocks.correction.dropped {"block":"N° 7"}']);
    assert.equal(screen.canLeave(), true);
    // Enregistrer ou annuler une saisie ne dit rien de tel.
    card("j1-s9").toggle("edit").fire("click");
    card("j1-s9").field("text").value = "Autre.";
    card("j1-s9").field("text").fire("input");
    card("j1-s9").cancel().fire("click");
    await screen.reload();
    assert.equal(state.toasts.length, 1);
    screen.destroy();
  });
});

describe("écran du document : quitter l'onglet avec une correction non enregistrée", async () => {
  dom.holdTimers();
  const { mount } = await import(web("screens/document.js"));

  test("changer d'onglet ou quitter l'écran prévient ; refusé, l'onglet et la saisie restent", async () => {
    const confirms: string[] = [];
    let answer = false;
    (globalThis as any).window.confirm = (message: string) => { confirms.push(message); return answer; };
    const api = {
      document: async () => ({ id: 1, name: "Recueil", profileId: "p", progress: { done: 1, total: 1 } }),
      jobs: async () => ({ jobs: [] }),
      blocks: async () => structuredClone(view([block("j1-s1")])),
      blocksExportUrl: () => "x",
    };
    const rootElement = new El("main");
    const screen = mount(rootElement, {
      t, api, locale: "fr", profiles: async () => [{ id: "p", assembly: { textField: "texte" } }], setTitle() {}, toast() {}, replaceHash() {},
    }, { parts: ["documents", "1", "blocs"] });
    await dom.tick();
    const byKey = (key: string) => [...rootElement.walk()].find((element: any) => element.dataset.key === key) as any;
    const selected = () => [...rootElement.walk()].filter((element: any) => element.attrs.role === "tab" && element.attrs["aria-selected"] === "true").map((element: any) => element.dataset.tab);
    assert.deepEqual([selected(), screen.canLeave()], [["blocks"], true]);

    byKey("correction-edit-j1-s1-fr").fire("click");
    byKey("edit-j1-s1-fr-text").value = "Saisie en cours.";
    byKey("edit-j1-s1-fr-text").fire("input");
    assert.equal(screen.canLeave(), false);

    byKey("tab-pages").fire("click");
    assert.deepEqual([confirms, selected()], [["review.leave"], ["blocks"]]);
    assert.equal(byKey("edit-j1-s1-fr-text").value, "Saisie en cours.", "la saisie est toujours là");

    answer = true;
    byKey("tab-pages").fire("click");
    assert.deepEqual([confirms.length, selected(), screen.canLeave()], [2, ["pages"], true]);
    screen.destroy();
  });
});
