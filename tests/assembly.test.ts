// Assemblage des segments de pages successives en blocs : module pur, données fictives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { assemble, joinTexts } from "../src/assembly/index.ts";
import type { AssemblyPage, AssemblyRules } from "../src/assembly/index.ts";

const RULES: AssemblyRules = { textField: "texte", continuesField: "suite", keyFields: ["numero", "date"] };

interface Segment { numero?: string | null; date?: string | null; texte: string | null; suite?: boolean }
const segment = (s: Segment) => ({ numero: null, date: null, suite: false, ...s });

/** Pages terminées, dans l'ordre ; `null` : page en erreur, sans donnée. */
function pages(...list: (Segment[] | null | "pending")[]): AssemblyPage[] {
  return list.map((segments, pageIndex) => ({
    pageIndex, jobId: 100 + pageIndex, name: `page-${pageIndex + 1}.png`,
    state: segments === null ? "error" : segments === "pending" ? "pending" : "done",
    ...(Array.isArray(segments) && { data: segments.map(segment) }),
  }));
}

describe("blocs", () => {
  test("un texte sur deux pages forme un seul bloc, dans l'ordre des pages", () => {
    const blocks = assemble(RULES, pages(
      [{ numero: "7", date: "3 mai", texte: "Le camp ouvre lundi et" }],
      [{ texte: "ferme samedi.", suite: true }],
    ));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].text, "Le camp ouvre lundi et ferme samedi.");
    assert.deepEqual(blocks[0].parts.map((part) => part.pageIndex), [0, 1]);
    assert.deepEqual(blocks[0].uncertain, []);
  });

  test("un texte sur trois pages : la page du milieu est tout entière une suite", () => {
    const blocks = assemble(RULES, pages(
      [{ numero: "1", texte: "Premier ordre." }, { numero: "2", texte: "Le second commence ici," }],
      [{ texte: "se poursuit là,", suite: true }],
      [{ texte: "et finit enfin.", suite: true }, { numero: "3", texte: "Troisième ordre." }],
    ));
    assert.deepEqual(blocks.map((block) => block.text), [
      "Premier ordre.", "Le second commence ici, se poursuit là, et finit enfin.", "Troisième ordre.",
    ]);
    assert.deepEqual(blocks[1].parts.map((part) => part.jobId), [100, 101, 102]);
    assert.deepEqual(blocks.flatMap((block) => block.uncertain), []);
  });

  test("un segment à en-tête ouvre un nouveau bloc ; le titre vient des champs clés", () => {
    const blocks = assemble(RULES, pages(
      [{ numero: "4", date: "1er juin", texte: "Texte du quatre." }],
      [{ numero: "5", texte: "Texte du cinq." }],
    ));
    assert.deepEqual(blocks.map((block) => block.title), ["4 · 1er juin", "5"]);
    assert.deepEqual(blocks[0].key, { numero: "4", date: "1er juin" });
    assert.deepEqual(blocks[1].key, { numero: "5", date: null });
  });

  test("identifiants attribués par le service : stables, tirés de la page et du rang du segment", () => {
    const input = () => pages(
      [{ numero: "1", texte: "Un." }, { numero: "2", texte: "Deux, et" }],
      [{ texte: "suite.", suite: true }, { numero: "3", texte: "Trois." }],
    );
    const first = assemble(RULES, input());
    assert.deepEqual(first.map((block) => block.id), ["j100-s1", "j100-s2", "j101-s2"]);
    assert.deepEqual(assemble(RULES, input()), first);
    // Aucun champ rendu par le modèle n'entre dans l'identifiant.
    const renumbered = input();
    (renumbered[0].data as Segment[])[1].numero = "22";
    assert.deepEqual(assemble(RULES, renumbered).map((block) => block.id), first.map((block) => block.id));
  });

  test("« suite » ne vaut que pour le premier segment d'une page", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un." }, { texte: "Hors ordre.", suite: true }]));
    assert.deepEqual(blocks.map((block) => block.text), ["Un.", "Hors ordre."]);
  });

  test("racine objet : la page vaut un seul segment ; page sans segment : transparente", () => {
    const list = pages([{ numero: "9", texte: "Début sans fin," }], [], [{ texte: "puis la fin.", suite: true }]);
    list[0].data = (list[0].data as unknown[])[0];
    const blocks = assemble(RULES, list);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].text, "Début sans fin, puis la fin.");
    assert.deepEqual(blocks[0].uncertain, []);
  });

  test("données inattendues : ignorées sans erreur", () => {
    const list = pages([{ numero: "1", texte: "Un." }]);
    list.push({ pageIndex: 1, jobId: 101, name: "p2", state: "done", data: ["texte nu", 3, null, { texte: 12, suite: "oui" }] });
    const blocks = assemble(RULES, list);
    assert.deepEqual(blocks.map((block) => block.text), ["Un.", ""]);
  });
});

describe("jointure", () => {
  test("espace par défaut, blancs de bord retirés", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "  Fin de page,  \n" }], [{ texte: "\n début de page.", suite: true }]));
    assert.equal(blocks[0].text, "Fin de page, début de page.");
    assert.deepEqual(blocks[0].parts.map((part) => [part.separator, part.text]), [["", "Fin de page,"], [" ", "début de page."]]);
  });

  test("mot coupé par un trait d'union et repris par une minuscule : recollé", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Les éclai-" }], [{ texte: "reurs partent.", suite: true }]));
    assert.equal(blocks[0].text, "Les éclaireurs partent.");
    assert.deepEqual(blocks[0].parts.map((part) => part.text), ["Les éclai", "reurs partent."]);
    assert.equal(blocks[0].parts[1].separator, "");
    assert.deepEqual(blocks[0].uncertain, []);
  });

  test("cyrillique, et trait d'union typographique", () => {
    assert.deepEqual(joinTexts("Начальник дру\u2010", "жины", " "), { previous: "Начальник дру", separator: "" });
  });

  test("trait d'union gardé devant une majuscule, un chiffre ou après autre chose qu'une lettre", () => {
    assert.deepEqual(joinTexts("Saint-", "Denis", " "), { previous: "Saint-", separator: " " });
    assert.deepEqual(joinTexts("pages 12-", "14", " "), { previous: "pages 12-", separator: " " });
    assert.deepEqual(joinTexts("fin —", "suite", " "), { previous: "fin —", separator: " " });
  });

  test("séparateur choisi par le profil ; le mot coupé reste recollé", () => {
    const rules = { ...RULES, joiner: "\n" };
    const blocks = assemble(rules, pages([{ numero: "1", texte: "Ligne une" }], [{ texte: "ligne deux, cou-", suite: true }], [{ texte: "pée.", suite: true }]));
    assert.equal(blocks[0].text, "Ligne une\nligne deux, coupée.");
  });

  test("provenance : chaque partie nomme sa page et son travail ; le texte est la somme des parties", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un" }], [{ texte: "deux", suite: true }], [{ texte: "trois.", suite: true }]));
    assert.deepEqual(blocks[0].parts.map(({ pageIndex, jobId, name }) => ({ pageIndex, jobId, name })), [
      { pageIndex: 0, jobId: 100, name: "page-1.png" }, { pageIndex: 1, jobId: 101, name: "page-2.png" },
      { pageIndex: 2, jobId: 102, name: "page-3.png" },
    ]);
    assert.equal(blocks[0].parts.map((part) => part.separator + part.text).join(""), blocks[0].text);
  });

  test("segment de suite sans texte : aucune espace ajoutée", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un," }], [{ texte: null, suite: true }], [{ texte: "deux.", suite: true }]));
    assert.equal(blocks[0].text, "Un, deux.");
  });
});

describe("ruptures signalées", () => {
  const reasons = (block: { uncertain: { reason: string; pageIndex: number }[] }) =>
    block.uncertain.map(({ reason, pageIndex }) => `${reason}@${pageIndex}`);

  test("page en erreur au milieu d'un bloc : bloc incertain, avec la page en cause", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Début," }], null, [{ texte: "fin.", suite: true }]));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].text, "Début, fin.");
    assert.deepEqual(blocks[0].uncertain, [{ reason: "missing_page", pageIndex: 1, jobId: 101, name: "page-2.png" }]);
  });

  test("page pas encore lue avant un nouvel en-tête : seul le bloc d'avant est incertain", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un." }], "pending", [{ numero: "2", texte: "Deux." }]));
    assert.deepEqual(blocks.map(reasons), [["missing_page@1"], []]);
  });

  test("page manquante avant un texte sans en-tête : les deux blocs sont incertains", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un." }], null, [{ texte: "Texte sans en-tête." }]));
    assert.deepEqual(blocks.map(reasons), [["missing_page@1"], ["missing_page@1"]]);
  });

  test("dernière page manquante : le dernier bloc est incertain", () => {
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Un." }, { numero: "2", texte: "Deux." }], null));
    assert.deepEqual(blocks.map(reasons), [[], ["missing_page@1"]]);
  });

  test("« suite » après une fin nette", () => {
    for (const end of ["La séance est levée.", "Est-ce clair ?", "« Toujours prêts ! »", "Fin…"]) {
      const blocks = assemble(RULES, pages([{ numero: "1", texte: end }], [{ texte: "Autre chose.", suite: true }]));
      assert.equal(blocks.length, 1, end);
      assert.deepEqual(reasons(blocks[0]), ["continuation_after_end@1"], end);
    }
  });

  test("pas de « suite » après une phrase inachevée : le bloc coupé est incertain", () => {
    for (const end of ["Le chef de troupe", "Le chef,", "Le che-", "en 1925"]) {
      const blocks = assemble(RULES, pages([{ numero: "1", texte: end }], [{ numero: "2", texte: "Deux." }]));
      assert.deepEqual(blocks.map(reasons), [["no_continuation_after_break@1"], []], end);
    }
    // Sans en-tête, le texte qui suit est peut-être la suite : lui aussi est signalé.
    const blocks = assemble(RULES, pages([{ numero: "1", texte: "Le chef de" }], [{ texte: "troupe signe." }]));
    assert.deepEqual(blocks.map(reasons), [["no_continuation_after_break@1"], ["no_continuation_after_break@1"]]);
  });

  test("« suite » sans rien avant, ou avec un en-tête : nouveau bloc, signalé", () => {
    const first = assemble(RULES, pages([{ texte: "milieu d'un ordre.", suite: true }]));
    assert.deepEqual(first.map(reasons), [["continuation_without_start@0"]]);
    const heading = assemble(RULES, pages([{ numero: "1", texte: "Un." }], [{ numero: "2", texte: "Deux.", suite: true }]));
    assert.deepEqual(heading.map((block) => block.text), ["Un.", "Deux."]);
    assert.deepEqual(heading.map(reasons), [[], ["continuation_with_heading@1"]]);
  });

  test("aucune rupture : fin nette puis nouvel en-tête, phrase inachevée puis suite", () => {
    const blocks = assemble(RULES, pages(
      [{ numero: "1", texte: "Un." }], [{ numero: "2", texte: "Deux, et" }], [{ texte: "trois.", suite: true }]));
    assert.deepEqual(blocks.flatMap(reasons), []);
  });
});
