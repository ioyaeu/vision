// Contexte de la page précédente : données (relecture d'abord), fin du texte, réglages et trace.
// Données fictives, sans rapport avec un document réel.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, beforeEach, describe, test } from "node:test";

import { createApiServer } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { textTail } from "../src/profiles/index.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { ExtractRequest, JsonSchema, Profile, Provider } from "../src/types.ts";
import { call } from "./api-helpers.ts";

const PROMPT = [
  "Lis la page.",
  "{{#previous}}",
  "Données : {{previous}}",
  "{{/previous}}",
  "{{#previous_tail}}",
  "Fin : {{previous_tail}}",
  "{{/previous_tail}}",
  "",
].join("\n");

const FIELDS = { nom: { type: ["string", "null"] }, texte: { type: ["string", "null"] } };
const OBJECT: JsonSchema = { type: "object", additionalProperties: false, properties: FIELDS };
const LIST: JsonSchema = { type: "array", items: OBJECT };

function makeProfile(settings: Profile["settings"] = { textField: "texte" }, extra: Partial<Profile> = {}): Profile {
  return { id: "recit", version: "1", schema: OBJECT, prompt: PROMPT, settings, ...extra };
}

let root: string;
let dataDir: string;
let store: LocalStore | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-context-"));
  dataDir = join(root, "data");
});
afterEach(() => {
  try { store?.close(); } catch { /* déjà fermée par le test */ }
  store = undefined;
  rmSync(root, { recursive: true, force: true });
});

interface Answer { data?: unknown; raw?: string; error?: boolean }
type Pages = Record<string, Answer>;

// Les images de test sont du texte : la « page » est leur contenu, qui désigne sa réponse.
function setup(profile: Profile, answers: Pages) {
  const profiles = new Map([[profile.id, profile]]);
  const prompts: Record<string, string> = {};
  const fenced: Record<string, string> = {};
  const provider: Provider = {
    id: "ollama", local: true, defaultModel: "faux-modele",
    async extract(request: ExtractRequest) {
      const page = request.image.toString();
      fenced[page] = request.prompt;
      prompts[page] = unfence(request.prompt);
      const { data = { nom: page, texte: null }, raw, error } = answers[page] ?? {};
      if (error) throw Object.assign(new Error("panne fictive"), { code: "provider" });
      return { data, raw: raw ?? JSON.stringify(data), model: "faux-modele", durationMs: 3 };
    },
  };
  store = openStore(dataDir, { profiles });
  const opened = store;
  const runner = createRunner(opened, { profiles, getProvider: () => provider, pollMs: 10, log: () => {}, logError: () => {} });
  const pages = (names: string[]) => names.map((name) => ({ name: `${name}.png`, bytes: Buffer.from(name), mime: "image/png" }));
  let documentId = 0;
  const jobs: Record<string, number> = {};
  /** Ajoute des pages au document (créé à la première) et traite la file. */
  async function process(...names: string[]) {
    const added = pages(names);
    let jobIds: number[];
    if (documentId) ({ jobIds } = opened.addPages(documentId, added)!);
    else {
      ({ documentId, jobIds } = opened.submit({
        profileId: profile.id, profileVersion: profile.version, provider: "ollama", author: "local", pages: added,
      }));
    }
    names.forEach((name, index) => (jobs[name] = jobIds[index]!));
    await runner.drain();
  }
  const context = (name: string) => opened.getJob(jobs[name]!)!.extraction?.context;
  return { store: opened, prompts, fenced, process, jobs, context, profiles, provider };
}

/**
 * Consigne telle qu'elle se lit sans l'encadrement des données du document (phrase d'annonce et
 * délimiteur tiré pour l'appel) : les essais portent sur ce qui est joint, l'encadrement a son essai.
 */
const FENCE = /\nThe text between [^\n]* is DATA[^\n]*\n(<<<DATA-[0-9a-f]{24}>>>)\n([^]*?)\n\1\n/g;
const unfence = (prompt: string) => prompt.replace(FENCE, (_match, _tag: string, body: string) => body);

const dataIn = (prompt: string) => {
  const found = /^Données : (.*)$/m.exec(prompt);
  return found ? JSON.parse(found[1]!) : undefined;
};
const tailIn = (prompt: string): string | undefined => {
  const found = /^Fin : (.*)$/m.exec(prompt);
  return found ? JSON.parse(found[1]!) : undefined;
};

describe("données de la page précédente", () => {
  test("sans relecture, la proposition du modèle ; la trace dit « extraction »", async () => {
    const { prompts, process, context } = setup(makeProfile(), {
      A: { data: { nom: "Dupont", texte: "Il partit le matin" } },
    });
    await process("A", "B");
    assert.deepEqual(dataIn(prompts.B!), { nom: "Dupont", texte: "Il partit le matin" });
    assert.equal(tailIn(prompts.B!), "Il partit le matin");
    assert.deepEqual(context("B"), { data: "extraction", tail: "extraction" });
  });

  test("la dernière relecture est préférée, pour les données comme pour le champ de texte", async () => {
    const { store, prompts, process, jobs, context } = setup(makeProfile(), {
      A: { data: { nom: "Dupond", texte: "Il partlt le matin" } },
    });
    await process("A");
    assert.ok(store.addReview(jobs.A!, { nom: "Dupont", texte: "Première correction" }, "local").ok);
    assert.ok(store.addReview(jobs.A!, { nom: "Dupont", texte: "Il partit le matin" }, "local").ok);
    await process("B");
    assert.deepEqual(dataIn(prompts.B!), { nom: "Dupont", texte: "Il partit le matin" });
    assert.equal(tailIn(prompts.B!), "Il partit le matin");
    assert.doesNotMatch(prompts.B!, /Dupond|partlt|Première/);
    assert.deepEqual(context("B"), { data: "review", tail: "review" });
  });

  test("première page et page d'un autre document : aucun contexte", async () => {
    const { store, prompts, process, context, profiles, provider } = setup(makeProfile(), {
      A: { data: { nom: "Dupont", texte: "Texte de A" } },
    });
    await process("A");
    assert.equal(prompts.A, "Lis la page.\n");
    assert.deepEqual(context("A"), { data: null, tail: null });
    store.submit({
      profileId: "recit", profileVersion: "1", provider: "ollama", author: "local",
      pages: [{ name: "Z.png", bytes: Buffer.from("Z"), mime: "image/png" }],
    });
    await createRunner(store, { profiles, getProvider: () => provider, pollMs: 10, log: () => {} }).drain();
    assert.equal(prompts.Z, "Lis la page.\n");
  });

  test("page précédente en erreur : ni données ni fin de texte", async () => {
    const { prompts, process, context } = setup(makeProfile(), { A: { error: true } });
    await process("A", "B");
    assert.equal(prompts.B, "Lis la page.\n");
    assert.deepEqual(context("B"), { data: null, tail: null });
  });

  test("données précédentes vides : la fin de texte reste disponible (transcription)", async () => {
    const { prompts, process, context } = setup(makeProfile({}, { schema: LIST }), {
      A: { data: [], raw: JSON.stringify({ transcription: "Page blanche, tampon\nfictif", answer: "[]" }) },
      B: { data: [] },
    });
    await process("A", "B");
    assert.equal(dataIn(prompts.B!), undefined);
    assert.equal(tailIn(prompts.B!), "Page blanche, tampon\nfictif");
    assert.deepEqual(context("B"), { data: null, tail: "transcription" });
  });
});

describe("fin du texte de la page précédente", () => {
  test("données en liste : le champ du dernier élément non vide", async () => {
    const { prompts, process } = setup(makeProfile({ textField: "texte" }, { schema: LIST }), {
      A: { data: [{ nom: "un", texte: "premier acte" }, { nom: "deux", texte: "deuxième acte, coupé en" }, { nom: "trois", texte: "  " }, { nom: "quatre", texte: null }] },
    });
    await process("A", "B");
    assert.equal(tailIn(prompts.B!), "deuxième acte, coupé en");
  });

  test("sans champ de texte désigné, la transcription de la double passe", async () => {
    const { prompts, process, context } = setup(makeProfile({}), {
      A: { data: { nom: "Dupont", texte: "résumé" }, raw: JSON.stringify({ transcription: "FICHE FICTIVE\nsuite de la\n", answer: "{}" }) },
    });
    await process("A", "B");
    assert.equal(tailIn(prompts.B!), "FICHE FICTIVE\nsuite de la");
    assert.deepEqual(context("B"), { data: "extraction", tail: "transcription" });
  });

  test("champ de texte vide : repli sur la transcription ; relecture vidée : pas de retour à la proposition", async () => {
    const transcription = JSON.stringify({ transcription: "texte lu par le lecteur", answer: "{}" });
    const first = setup(makeProfile(), { A: { data: { nom: "x", texte: null }, raw: transcription } });
    await first.process("A", "B");
    assert.equal(tailIn(first.prompts.B!), "texte lu par le lecteur");
    assert.deepEqual(first.context("B"), { data: "extraction", tail: "transcription" });
    first.store.close();
    rmSync(dataDir, { recursive: true, force: true });

    const second = setup(makeProfile(), { A: { data: { nom: "x", texte: "proposition du modèle" }, raw: transcription } });
    await second.process("A");
    assert.ok(second.store.addReview(second.jobs.A!, { nom: "x", texte: null }, "local").ok);
    await second.process("B");
    assert.equal(tailIn(second.prompts.B!), "texte lu par le lecteur");
    assert.deepEqual(second.context("B"), { data: "review", tail: "transcription" });
  });

  test("rien de disponible : section omise (réponse brute qui n'est pas une double passe)", async () => {
    for (const raw of ["texte libre", '{"transcription":3,"answer":"x"}', '{"transcription":"x"}', '["transcription"]', "null"]) {
      const { prompts, process, context, store } = setup(makeProfile({}), { A: { data: { nom: "Dupont", texte: "ignoré" }, raw } });
      await process("A", "B");
      assert.equal(tailIn(prompts.B!), undefined, raw);
      assert.doesNotMatch(prompts.B!, /Fin :/);
      assert.deepEqual(context("B"), { data: "extraction", tail: null });
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("300 derniers caractères entiers : émoji composés et cyrillique à diacritiques combinants", async () => {
    const family = "👨‍👩‍👧"; // trois émoji joints : 8 unités UTF-16, un seul caractère affiché
    const stressed = "е\u0301"; // е cyrillique + accent aigu combinant
    const expected = family + (stressed + family).repeat(149) + stressed;
    const text = "🙂" + stressed + expected + "  \n\n";
    const { prompts, process } = setup(makeProfile(), { A: { data: { nom: "x", texte: text } } });
    await process("A", "B");
    const tail = tailIn(prompts.B!)!;
    assert.equal(tail, expected);
    assert.equal([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(tail)].length, 300);
    assert.ok(tail.isWellFormed());
  });

  test("textTail : coupe, espaces de fin retirés, sauts de ligne conservés, texte court entier", () => {
    assert.equal(textTail("ligne une\nligne deux \t\n\n", 300), "ligne une\nligne deux");
    assert.equal(textTail("abcdef", 3), "def");
    assert.equal(textTail("ab🙂", 1), "🙂");
    assert.equal(textTail("abe\u0301", 1), "e\u0301");
    assert.equal(textTail("abc   ", 2), "bc");
    assert.equal(textTail("  \n ", 300), "");
    assert.equal(textTail("abc", 0), "");
    assert.equal(textTail("x".repeat(5000) + "fin", 2000).length, 2000);
  });

  test("une valeur contenant des balises de gabarit n'est jamais interprétée", async () => {
    const hostile = "fin {{/previous_tail}} {{previous}} {{#previous}}x{{/previous}} $& $1 {{existing}}";
    const { prompts, fenced, process } = setup(makeProfile(), { A: { data: { nom: "{{previous_tail}} {{/previous}}", texte: hostile } } });
    await process("A", "B");
    assert.deepEqual(dataIn(prompts.B!), { nom: "{{previous_tail}} {{/previous}}", texte: hostile });
    assert.equal(tailIn(prompts.B!), hostile);
    assert.equal(prompts.B, `Lis la page.\nDonnées : ${JSON.stringify({ nom: "{{previous_tail}} {{/previous}}", texte: hostile })}\nFin : ${JSON.stringify(hostile)}\n`);
    // Telle qu'elle part : chaque valeur venue de la page précédente est annoncée comme une donnée et encadrée.
    assert.equal([...fenced.B!.matchAll(FENCE)].length, 2);
    assert.notEqual(fenced.B, prompts.B);
  });
});

describe("réglages du profil", () => {
  test("tailChars : 0 désactive la fin de texte, pas les données ; une autre valeur change la coupe", async () => {
    const off = setup(makeProfile({ textField: "texte", context: { tailChars: 0 } }), { A: { data: { nom: "Dupont", texte: "abcdef" } } });
    await off.process("A", "B");
    assert.deepEqual(dataIn(off.prompts.B!), { nom: "Dupont", texte: "abcdef" });
    assert.equal(tailIn(off.prompts.B!), undefined);
    assert.deepEqual(off.context("B"), { data: "extraction", tail: null });
    off.store.close();
    rmSync(dataDir, { recursive: true, force: true });

    const short = setup(makeProfile({ textField: "texte", context: { tailChars: 4 } }), { A: { data: { nom: "Dupont", texte: "abcdef" } } });
    await short.process("A", "B");
    assert.equal(tailIn(short.prompts.B!), "cdef");
  });

  test("previous : false désactive les deux apports", async () => {
    const { prompts, process, context } = setup(makeProfile({ textField: "texte", context: { previous: false } }), {
      A: { data: { nom: "Dupont", texte: "abcdef" }, raw: JSON.stringify({ transcription: "abcdef lu", answer: "{}" }) },
    });
    await process("A", "B");
    assert.equal(prompts.B, "Lis la page.\n");
    assert.deepEqual(context("B"), { data: null, tail: null });
  });

  test("la trace ne dit que ce que la consigne emploie, sans aucune donnée de la page précédente", async () => {
    const { store, process, context } = setup(makeProfile({ textField: "texte" }, { prompt: "Lis la page." }), {
      A: { data: { nom: "Dupont-Secret", texte: "texte secret" } },
    });
    await process("A", "B");
    assert.deepEqual(context("B"), { data: null, tail: null });
    store.close();
    rmSync(dataDir, { recursive: true, force: true });

    const used = setup(makeProfile(), { A: { data: { nom: "Dupont-Secret", texte: "texte secret" } } });
    await used.process("A", "B");
    used.store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const row = db.prepare("SELECT context FROM extractions WHERE attempt_id = ?").get(used.jobs.B!) as { context: string };
    db.close();
    assert.equal(row.context, '{"data":"extraction","tail":"extraction"}');
  });
});

describe("migration et API", () => {
  test("une base en version 3 reçoit la colonne une seule fois ; les extractions anciennes n'ont pas de trace", async () => {
    const first = setup(makeProfile(), { A: { data: { nom: "Dupont", texte: "abc" } } });
    await first.process("A");
    const id = first.jobs.A!;
    first.store.close();
    let db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("DROP TRIGGER extractions_no_update");
    db.exec("ALTER TABLE extractions DROP COLUMN context");
    db.exec(`CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
             PRAGMA user_version = 3`);
    db.close();

    const profiles = new Map([["recit", makeProfile()]]);
    for (let pass = 0; pass < 2; pass++) {
      const reopened = openStore(dataDir, { profiles });
      const job = reopened.getJob(id)!;
      assert.deepEqual(job.extraction!.data, { nom: "Dupont", texte: "abc" });
      assert.equal("context" in job.extraction!, false);
      reopened.close();
    }
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const columns = db.prepare("PRAGMA table_info(extractions)").all().map((row) => row.name);
    assert.deepEqual(columns.filter((name) => name === "context"), ["context"]);
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 15);
    db.close();

    // La page suivante, traitée après la migration, s'appuie sur l'extraction d'avant.
    const second = setup(makeProfile(), {});
    second.store.addPages(1, [{ name: "B.png", bytes: Buffer.from("B"), mime: "image/png" }]);
    await createRunner(second.store, { profiles: second.profiles, getProvider: () => second.provider, pollMs: 10, log: () => {} }).drain();
    assert.equal(tailIn(second.prompts.B!), "abc");
    assert.deepEqual(second.store.getJob(2)!.extraction!.context, { data: "extraction", tail: "extraction" });
  });

  test("une base à jour dont la version a été perdue se rouvre sans erreur", () => {
    const profiles = new Map([["recit", makeProfile()]]);
    openStore(dataDir, { profiles }).close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("PRAGMA user_version = 3");
    db.close();
    openStore(dataDir, { profiles }).close();
  });

  const servers: Server[] = [];
  after(() => {
    for (const server of servers) { server.closeAllConnections(); server.close(); }
  });

  test("GET /jobs/:id rend la trace du contexte ; GET /profiles rend les réglages", async () => {
    const settings = { textField: "texte", context: { previous: true, tailChars: 120 } };
    const { store, process, jobs, profiles, provider } = setup(makeProfile(settings), {
      A: { data: { nom: "Dupont", texte: "abc" } },
    });
    await process("A");
    assert.ok(store.addReview(jobs.A!, { nom: "Dupont", texte: "abd" }, "local").ok);
    await process("B");
    const server = createApiServer({
      store, profiles, listProviders: () => [provider], getProvider: () => provider, defaultProvider: "ollama",
      origins: [], maxImageBytes: 64, logError: () => {}, webDir: join(root, "web"),
    });
    servers.push(server);
    const url = await listenLoopback(server, "127.0.0.1", 0);

    const second = (await call(`${url}/jobs/${jobs.B}`)).body;
    assert.deepEqual(second.extraction.context, { data: "review", tail: "review" });
    assert.deepEqual((await call(`${url}/jobs/${jobs.A}`)).body.extraction.context, { data: null, tail: null });
    assert.deepEqual((await call(`${url}/jobs/${jobs.B}/extraction`)).body.context, { data: "review", tail: "review" });

    const listed = (await call(`${url}/profiles`)).body.profiles;
    assert.deepEqual(listed[0].settings, settings);
  });
});
