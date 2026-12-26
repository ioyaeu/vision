// Écrans de l'interface montés sur un faux document : relecture pendant une panne du service, reprise
// d'une soumission, rotation pendant une détection (données fictives).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { openStore } from "../src/store/index.ts";
// @ts-expect-error doublures sans types
import { El, install, stub, t } from "./web-dom/fake-dom.mjs";

const dom = install();
stub("/screens/review.js", ["../preparation-tool.js", "../rerun-dialog.js", "../confirm-delete.js"]);
stub("/screens/submit.js", ["../model-picker.js", "../preparation-dialog.js"]);
stub("/preparation-tool.js", ["./dom.js", "./crop-overlay.js", "./viewer.js"]);
const web = (path: string) => new URL(`../web/assets/js/${path}`, import.meta.url).href;

const root = mkdtempSync(join(tmpdir(), "vision-ecrans-"));
after(() => rmSync(root, { recursive: true, force: true }));
const network = () => Object.assign(new Error("coupure"), { code: "network", status: 0 });

describe("relecture", async () => {
  dom.holdTimers();
  const { mount } = await import(web("screens/review.js"));
  const profile = { id: "p", version: "1", schema: { type: "array", items: { type: "object", properties: { titre: { type: ["string", "null"] } } } } };

  function setup({ pending = false, reviews = [] as unknown[], reviewMatch = undefined as unknown } = {}) {
    const job = {
      id: 1, documentId: 1, pageIndex: 0, pageName: "page.png", documentName: "Dossier Martin", state: "done", profileId: "p", retainedAttemptId: 1, reviews,
      ...(reviewMatch !== undefined && { reviewMatch }),
      extraction: { data: [{ titre: "A" }, { titre: "B" }], raw: "[]", profileVersion: "1", model: "m", durationMs: 1 },
      attempts: [{ id: 1, state: "done", retained: true, provider: "faux", createdAt: "2026-01-01T00:00:00Z" },
        ...(pending ? [{ id: 2, state: "pending", retained: false, provider: "faux", createdAt: "2026-01-01T00:00:00Z" }] : [])],
    };
    const state = { fail: false as false | Error, sent: null as unknown, resolve: null as null | ((value: unknown) => void), titles: [] as string[] };
    const api = {
      job: async () => { if (state.fail) throw state.fail; return structuredClone(job); },
      jobs: async () => ({ jobs: [] }), imageUrl: () => "x", retain: async () => {}, next: async () => ({ id: null }),
      review: (_id: number, data: unknown) => { state.sent = structuredClone(data); return new Promise((resolve) => { state.resolve = resolve; }); },
    };
    const rootElement = new El("main");
    dom.timers.length = 0;
    const screen = mount(rootElement, { t, api, locale: "fr", profiles: async () => [profile], setTitle: (text: string) => state.titles.push(text), toast() {}, navigate() {} }, { parts: ["travaux", "1"] });
    return { state, root: rootElement, screen };
  }
  const inputs = (rootElement: any) => [...rootElement.walk()].filter((element: any) => element.tagName === "INPUT" && element.attrs.type === "text" && element.shown);
  const refreshTimer = () => dom.timers.findLast((timer: any) => timer.ms === 5000);
  const banner = (rootElement: any) => rootElement.find((element: any) => element.dataset.key === "connection");

  test("un rafraîchissement en échec ne retire ni le formulaire ni la saisie ; il prévient et réessaie", async () => {
    const { state, root: rootElement, screen } = setup({ pending: true });
    await dom.tick();
    const field = inputs(rootElement)[0];
    field.value = "corrigé à la main";
    field.fire("input");

    state.fail = network();
    const refresh = refreshTimer();
    dom.timers.length = 0;
    refresh.run();
    await dom.tick();
    assert.equal(inputs(rootElement)[0], field, "le champ est toujours à l'écran");
    assert.equal(field.value, "corrigé à la main");
    assert.equal(screen.canLeave(), false, "la saisie non enregistrée est toujours là");
    assert.equal(banner(rootElement).shown, true);
    assert.match(banner(rootElement).text, /review\.unreachable/);
    assert.ok(refreshTimer(), "un nouvel essai est programmé");

    // Le service revient : le bandeau part, le formulaire n'a pas été reconstruit.
    state.fail = false;
    refreshTimer().run();
    await dom.tick();
    assert.equal(banner(rootElement).shown, false);
    assert.equal(inputs(rootElement)[0], field);
    dom.listeners.keydown({ key: "s", ctrlKey: true, preventDefault() {}, target: null });
    await dom.tick();
    assert.deepEqual(state.sent, [{ titre: "corrigé à la main" }, { titre: "B" }], "Ctrl+S envoie bien la saisie");
    screen.destroy();
  });

  test("premier chargement en échec : l'écran se rétablit de lui-même quand le service revient", async () => {
    const { state, root: rootElement, screen } = setup();
    state.fail = network();
    // Le montage a déjà lancé le chargement, qui a réussi : on repart d'un écran neuf, service arrêté.
    screen.destroy();
    const failing = { fail: network() as false | Error };
    const api = { job: async () => { if (failing.fail) throw failing.fail; return { id: 1, documentId: 1, pageIndex: 0, pageName: "p", state: "done", profileId: "p", retainedAttemptId: 1, reviews: [], attempts: [{ id: 1, state: "done", retained: true, provider: "faux", createdAt: "2026-01-01T00:00:00Z" }], extraction: { data: [{ titre: "A" }], raw: "[]", profileVersion: "1", model: "m", durationMs: 1 } }; }, jobs: async () => ({ jobs: [] }), imageUrl: () => "x" };
    const second = new El("main");
    dom.timers.length = 0;
    const again = mount(second, { t, api, locale: "fr", profiles: async () => [profile], setTitle() {}, toast() {}, navigate() {} }, { parts: ["travaux", "1"] });
    await dom.tick();
    assert.equal(inputs(second).length, 0);
    assert.equal(banner(second).shown, true);
    failing.fail = false;
    refreshTimer().run();
    await dom.tick();
    assert.equal(inputs(second).length, 1, "le formulaire apparaît sans recharger la page");
    assert.equal(banner(second).shown, false);
    again.destroy();
    void rootElement;
  });

  test("ce qui est marqué enregistré est exactement ce qui a été envoyé", async () => {
    const { state, root: rootElement, screen } = setup();
    await dom.tick();
    const field = inputs(rootElement)[0];
    field.value = "version envoyée";
    field.fire("input");
    rootElement.find((element: any) => element.dataset.key === "save").fire("click");
    await dom.tick();
    field.value = "tapé pendant l'envoi";
    field.fire("input");
    state.resolve!({ reviews: [{}] });
    await dom.tick();
    assert.deepEqual(state.sent, [{ titre: "version envoyée" }, { titre: "B" }]);
    assert.equal(field.value, "tapé pendant l'envoi");
    assert.equal(screen.canLeave(), false, "la frappe faite pendant l'envoi reste non enregistrée");
    screen.destroy();
  });

  test("page relue rouverte : les fiches sont appariées par identité, pas par rang", async () => {
    // La relecture avait retiré la fiche A : le service apparie la fiche restante à la proposition B.
    const { root: rootElement, screen } = setup({ reviews: [{ data: [{ titre: "B" }], author: "x", createdAt: "2026-01-02T00:00:00Z" }], reviewMatch: { pairs: [[0, 1]] } });
    await dom.tick();
    assert.deepEqual(inputs(rootElement).map((field: any) => field.value), ["B"]);
    assert.match(rootElement.find((element: any) => element.className === "savebar__summary").text, /"count":1\b/, "une seule modification : la fiche retirée");
    assert.match(rootElement.find((element: any) => element.className === "record__removed").text, /"value":"A"/);
    assert.equal(screen.canLeave(), true);
    screen.destroy();
  });

  test("le titre de l'onglet ne porte ni le nom du document ni celui de la page", async () => {
    const { state, screen } = setup();
    await dom.tick();
    assert.ok(state.titles.length > 0);
    assert.ok(state.titles.every((title) => !/Martin|page\.png/.test(title)), state.titles.join(" | "));
    screen.destroy();
  });
});

describe("soumission", async () => {
  const { mount } = await import(web("screens/submit.js"));
  const profile = (id: string) => ({ id, version: "1", prompt: "x", settings: {}, schema: { type: "array" } });
  const profiles = new Map([["ancien", profile("ancien")], ["nouveau", profile("nouveau")]]);
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);
  const decode = (page: { name: string; data: string }) => ({ name: page.name, bytes: Buffer.from(page.data, "base64"), mime: "image/png" });

  async function setup(name: string) {
    const store = openStore(join(root, name), { profiles });
    const net = { down: true, cutAfterCreate: false };
    const calls: string[] = [];
    const guard = () => { if (net.down) throw network(); };
    const api = {
      lookup: async (hashes: string[]) => { calls.push("lookup"); guard(); return store.lookupPages(hashes); },
      submission: async (token: string) => {
        calls.push("submission"); guard();
        const found = store.findSubmission(token);
        if (!found) throw Object.assign(new Error("introuvable"), { code: "not_found", status: 404 });
        return found;
      },
      createDocument: async (body: any) => {
        calls.push("createDocument"); guard();
        if (body.attemptToken && store.findSubmission(body.attemptToken)) throw Object.assign(new Error("déjà créé"), { code: "submission_exists", status: 409 });
        const created = store.submit({ profileId: body.profile, profileVersion: "1", provider: body.provider, author: "essai", name: body.name, token: body.attemptToken, pages: body.pages.map(decode) });
        if (net.cutAfterCreate) { net.cutAfterCreate = false; throw network(); } // la réponse se perd
        return created;
      },
      addPages: async (id: number, pages: any[]) => { calls.push(`addPages(${id})`); guard(); return { documentId: id, jobIds: store.addPages(id, pages.map(decode))!.jobIds }; },
    };
    const rootElement = new El("main");
    const screen = mount(rootElement, { t, api, locale: "fr", setTitle() {}, toast() {}, profiles: async () => [...profiles.values()], providers: async () => [{ id: "ollama", default: true, local: true }] });
    await dom.tick(30);
    const choose = async (marks: number[]) => {
      const input = rootElement.find((element: any) => element.attrs.id === "submit-folder");
      input.files = marks.map((n) => ({ name: `p${n}.png`, type: "image/png", size: 9, webkitRelativePath: `dossier/p${n}.png`, arrayBuffer: async () => new Uint8Array(png(n)).buffer }));
      input.fire("change");
      await dom.tick(30);
    };
    const send = () => rootElement.find((element: any) => element.tagName === "BUTTON" && element.className === "btn btn--primary" && (element.listeners.click?.length ?? 0) > 0);
    const documents = () => store.listJobs().map((job) => [job.documentId, job.pageName, job.profileId]);
    return { store, net, calls, root: rootElement, screen, choose, send, documents };
  }

  test("« Reprendre » après un échec n'adopte pas un ancien document qui contient les mêmes images", async () => {
    const s = await setup("reprise-1");
    const old = s.store.submit({ profileId: "ancien", profileVersion: "1", provider: "distant", author: "essai", name: "vieux dossier", pages: [1, 2].map((n) => ({ name: `p${n}.png`, bytes: png(n), mime: "image/png" })) });
    s.root.find((element: any) => element.attrs.id === "submit-profile").value = "nouveau";
    await s.choose([1, 2, 3]); // service arrêté : la reconnaissance échoue
    s.send().fire("click");
    await dom.tick(30);
    s.net.down = false;
    s.send().fire("click");
    await dom.tick(60);
    assert.ok(!s.calls.includes(`addPages(${old.documentId})`), s.calls.join(", "));
    assert.deepEqual(s.documents().filter(([documentId]) => documentId === old.documentId).length, 2, "l'ancien document n'a rien reçu");
    const created = s.documents().filter(([documentId]) => documentId !== old.documentId);
    assert.deepEqual(created.map(([, page, profileId]) => [page, profileId]), [["p1.png", "nouveau"], ["p2.png", "nouveau"], ["p3.png", "nouveau"]]);
    s.screen.destroy();
    s.store.close();
  });

  test("réponse perdue après la création : la reprise retrouve le document de cette tentative par son jeton", async () => {
    const s = await setup("reprise-2");
    s.net.down = false;
    s.root.find((element: any) => element.attrs.id === "submit-profile").value = "nouveau";
    await s.choose([1, 2, 3]);
    s.net.cutAfterCreate = true;
    s.send().fire("click");
    await dom.tick(60);
    assert.equal(s.store.listDocuments().total, 1, "le document a bien été créé, la réponse s'est perdue");
    s.send().fire("click");
    await dom.tick(60);
    assert.equal(s.store.listDocuments().total, 1, "pas de second document");
    assert.ok(s.calls.includes("submission"));
    assert.deepEqual(s.documents().map(([, page]) => page), ["p1.png", "p2.png", "p3.png"]);
    assert.match(s.root.find((element: any) => element.className === "notice notice--success").text, /submit\.done/);
    s.screen.destroy();
    s.store.close();
  });
});

describe("préparation d'une page", async () => {
  const { createPreparationTool } = await import(web("preparation-tool.js"));
  const { created } = await import(new URL("./web-dom/stubs/viewer.js", import.meta.url).href);

  test("une rotation pendant la détection écarte le cadre calculé pour l'ancienne orientation", async () => {
    let answer!: (value: unknown) => void;
    const asked: number[] = [];
    const changes: any[] = [];
    createPreparationTool({
      t, locale: "fr", src: "x", alt: "x", preparation: { rotation: 0, crop: null },
      detect: (rotation: number) => { asked.push(rotation); return new Promise((resolve) => { answer = resolve; }); },
      onChange: (value: unknown) => changes.push(value),
    });
    const viewer = created.at(-1);
    viewer.extras.buttons[0].props.onclick();
    assert.deepEqual(asked, [0]);
    viewer.click(90);
    answer({ box: { x: 0.1, y: 0.05, width: 0.5, height: 0.9 }, confidence: 0.9 });
    await dom.tick();
    assert.deepEqual(changes, [{ rotation: 90, crop: null }], "seule la rotation est notifiée : le cadre de l'ancienne orientation n'est pas appliqué");
  });
});

describe("relecture : champ de texte en Markdown, bascule Aperçu / Modifier", async () => {
  dom.holdTimers();
  const { mount } = await import(web("screens/review.js"));
  const schema = { type: "array", items: { type: "object", properties: { number: { type: ["string", "null"] }, text: { type: "string" }, text_old: { type: ["string", "null"] } } } };
  const markdown = { id: "p", version: "1", schema, assembly: { textField: "text", continuesField: "suite", keyFields: ["number"], extraTextFields: ["text_old"], markup: "markdown" } };
  const plain = { ...markdown, assembly: { ...markdown.assembly, markup: undefined } };
  const DATA = [{ number: "№ 1", text: "# Глава\nТекст с *курсивом*.", text_old: "# Глава\nТекстъ." }];

  function setup(profile: unknown = markdown, failure: null | { code: string; details: unknown } = null) {
    const job = {
      id: 1, documentId: 1, pageIndex: 0, pageName: "page.png", documentName: "Recueil", state: "done", profileId: "p", retainedAttemptId: 1, reviews: [],
      extraction: { data: DATA, raw: "[]", profileVersion: "1", model: "m", durationMs: 1 },
      attempts: [{ id: 1, state: "done", retained: true, provider: "faux", createdAt: "2026-01-01T00:00:00Z" }],
    };
    const state = { sent: null as unknown, focused: [] as any[] };
    const api = {
      job: async () => structuredClone(job), jobs: async () => ({ jobs: [] }), imageUrl: () => "x", retain: async () => {}, next: async () => ({ id: null }),
      review: async (_id: number, data: unknown) => {
        state.sent = structuredClone(data);
        if (failure) throw Object.assign(new Error("refus"), failure);
        return { reviews: [{}] };
      },
    };
    const rootElement = new El("main");
    const screen = mount(rootElement, { t, api, locale: "fr", profiles: async () => [profile], setTitle() {}, toast() {}, navigate() {} }, { parts: ["travaux", "1"] });
    const all = () => [...rootElement.walk()] as any[];
    const field = (name: string) => {
      const index = Object.keys(schema.items.properties).indexOf(name);
      const area = all().find((element) => element.tagName === "TEXTAREA" && String(element.attrs.id).endsWith(`-${index}`));
      const row = area.parent;
      const within = () => [...row.walk()] as any[];
      area.focus = () => state.focused.push(area);
      return {
        area, row,
        preview: () => within().find((element) => element.className === "field__preview"),
        button: (kind: string) => within().find((element) => element.dataset.key === `markdown-${kind}-${area.attrs.id}`),
        modified: () => within().find((element) => element.className === "field__mark"),
      };
    };
    return { state, root: rootElement, screen, field, all };
  }
  const tagsOf = (element: any) => [...element.walk()].map((child: any) => child.tagName).filter((tag: string) => tag !== "#TEXT");

  test("par défaut l'aperçu mis en forme est montré, la zone de saisie cachée ; deux boutons à deux états", async () => {
    const { field, screen } = setup();
    await dom.tick();
    const text = field("text");
    assert.deepEqual([text.preview().shown, text.area.shown], [true, false]);
    assert.deepEqual(tagsOf(text.preview()), ["DIV", "DIV", "H4", "P", "EM"]);
    assert.equal(text.preview().text, "ГлаваТекст с курсивом.");
    assert.deepEqual([text.button("preview").attrs["aria-pressed"], text.button("edit").attrs["aria-pressed"]], ["true", "false"]);
    assert.deepEqual([text.button("preview").text, text.button("edit").text], ["review.markdown.preview", "review.markdown.edit"]);
    assert.equal(field("text_old").preview().shown, true, "l'autre champ déclaré a sa propre bascule");
    screen.destroy();
  });

  test("Modifier montre la saisie en Markdown brut et lui donne le focus ; Aperçu rend la valeur courante, non enregistrée", async () => {
    const { field, state, screen } = setup();
    await dom.tick();
    const text = field("text");
    text.button("edit").fire("click");
    assert.deepEqual([text.preview().shown, text.area.shown, state.focused.at(-1)], [false, true, text.area]);
    assert.equal(text.area.value, "# Глава\nТекст с *курсивом*.");
    assert.deepEqual([text.button("preview").attrs["aria-pressed"], text.button("edit").attrs["aria-pressed"]], ["false", "true"]);
    assert.deepEqual([field("text_old").preview().shown, field("text_old").area.shown], [true, false], "l'état vaut champ par champ");

    text.area.value = "## Раздел\n> **Замечание.** Новое.";
    text.area.fire("input");
    assert.equal(text.modified().hidden, false, "« modifié » visible en saisie");
    text.button("preview").fire("click");
    assert.deepEqual([text.preview().shown, text.area.shown], [true, false]);
    assert.deepEqual(tagsOf(text.preview()), ["DIV", "DIV", "H5", "BLOCKQUOTE", "P", "STRONG"]);
    assert.equal(text.modified().hidden, false, "« modifié » visible en aperçu");
    assert.equal(text.area.value, "## Раздел\n> **Замечание.** Новое.", "la saisie n'est pas perdue en basculant");
    assert.equal(screen.canLeave(), false);
    screen.destroy();
  });

  test("enregistrer depuis l'aperçu, au bouton ou au clavier, envoie ce qui a été saisi", async () => {
    const { field, state, root: rootElement, screen } = setup();
    await dom.tick();
    const text = field("text");
    text.button("edit").fire("click");
    text.area.value = "Texte *saisi*.";
    text.area.fire("input");
    text.button("preview").fire("click");
    dom.listeners.keydown({ key: "s", ctrlKey: true, preventDefault() {}, target: text.preview() });
    await dom.tick();
    assert.deepEqual(state.sent, [{ number: "№ 1", text: "Texte *saisi*.", text_old: "# Глава\nТекстъ." }]);
    state.sent = null;
    rootElement.find((element: any) => element.dataset.key === "save").fire("click");
    await dom.tick();
    assert.deepEqual(state.sent, [{ number: "№ 1", text: "Texte *saisi*.", text_old: "# Глава\nТекстъ." }]);
    screen.destroy();
  });

  test("une erreur de validation sur le champ repasse en Modifier et y place le focus", async () => {
    const { field, state, root: rootElement, screen } = setup(markdown, { code: "invalid_review", details: ["/0/text : texte requis"] });
    await dom.tick();
    const text = field("text");
    assert.equal(text.area.shown, false);
    rootElement.find((element: any) => element.dataset.key === "save").fire("click");
    await dom.tick();
    assert.deepEqual([text.preview().shown, text.area.shown], [false, true]);
    assert.equal(state.focused.at(-1), text.area);
    assert.equal(text.area.attrs["aria-invalid"], "true");
    assert.equal(field("text_old").area.shown, false, "le champ sans erreur reste en aperçu");
    screen.destroy();
  });

  test("champ vide : l'aperçu le dit ; rétablir la proposition rafraîchit l'aperçu", async () => {
    const { field, screen } = setup();
    await dom.tick();
    const old = field("text_old");
    old.button("edit").fire("click");
    old.area.value = "";
    old.area.fire("input");
    old.button("preview").fire("click");
    assert.equal(old.preview().text, "review.field.empty");
    [...old.row.walk()].find((element: any) => element.text === "review.field.restore").fire("click");
    assert.equal(old.preview().text, "ГлаваТекстъ.");
    assert.equal(old.area.value, "# Глава\nТекстъ.");
    screen.destroy();
  });

  test("profil sans balisage déclaré : aucune bascule, la zone de saisie comme avant", async () => {
    const { all, screen } = setup(plain);
    await dom.tick();
    assert.equal(all().filter((element) => element.className === "field__preview" || String(element.dataset.key ?? "").startsWith("markdown-")).length, 0);
    assert.deepEqual(all().filter((element) => element.tagName === "TEXTAREA").map((element) => element.shown), [true, true]);
    screen.destroy();
  });
});
