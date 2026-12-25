import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runEvalWith } from "../src/eval/command.ts";
import type { EvalDeps } from "../src/eval/command.ts";
import type { ExtractRequest, Profile, Provider } from "../src/types.ts";

const dataUrl = (content: string) => `data:image/jpeg;base64,${Buffer.from(content).toString("base64")}`;

const jsonlLine = (image: string, reference: unknown) => JSON.stringify({
  messages: [
    { role: "user", content: [{ type: "text", text: "consigne" }, { type: "image_url", image_url: { url: dataUrl(image) } }] },
    { role: "assistant", content: JSON.stringify(reference) },
  ],
});

const profile: Profile = {
  id: "ofpra-person",
  version: "1",
  schema: { type: "array", items: { type: "object", properties: { surname_firstname: {}, birth_date: {}, address: {} } } },
  prompt: "consigne",
  settings: {},
};

const person = (n: number) => ({ surname_firstname: `ZZNOM${n} Prenom`, birth_date: `1900-01-0${n}`, address: `ZZRUE ${n}` });

interface Setup {
  dir: string;
  file: string;
  calls: ExtractRequest[];
  out: string[];
  err: string[];
  deps: EvalDeps;
}

function setup(behaviour: (image: string) => unknown, env: Record<string, string> = {}, lines?: string[]): Setup {
  const dir = mkdtempSync(join(tmpdir(), "vision-eval-"));
  const file = join(dir, "ZZFICHIER.jsonl");
  writeFileSync(file, (lines ?? [1, 2, 3, 4].map((n) => jsonlLine(`img-${n}`, [person(n)]))).join("\n") + "\n");
  const calls: ExtractRequest[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const provider: Provider = {
    id: "ollama",
    local: true,
    defaultModel: "modele-defaut",
    async extract(request) {
      calls.push(request);
      const data = behaviour(request.image.toString());
      return { data, raw: JSON.stringify(data), model: request.model ?? "modele-defaut", durationMs: 100 };
    },
  };
  const deps: EvalDeps = {
    loadProfile: (id) => {
      if (id !== profile.id) throw new Error(`profil inconnu : ${id}`);
      return profile;
    },
    getProvider: (id) => {
      if (id !== "ollama") throw new Error(`fournisseur inconnu : ${id}`);
      return provider;
    },
    renderPrompt: (p) => p.prompt,
    validateData: (_p, data) =>
      JSON.stringify(data).includes("HORSLISTE") ? { ok: false, errors: ["ZZVALEUR refusée"] } : { ok: true, data },
    defaultProvider: "ollama",
    env,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
  return { dir, file, calls, out, err, deps };
}

const echo = (image: string) => [person(Number(image.slice(4)))];

test("rapport nominal écrit dans --out, avec réglages transmis au fournisseur", async () => {
  const s = setup(echo, { VISION_OLLAMA_URL: "http://exemple.invalid:11434" });
  try {
    const report = join(s.dir, "sous", "rapport.json");
    const code = await runEvalWith([s.file, "--model", "m1", "--timeout", "90", "--seed", "3", "--out", report], s.deps);
    assert.equal(code, 0);
    assert.equal(s.calls.length, 4);
    assert.equal(s.calls[0]!.baseUrl, "http://exemple.invalid:11434");
    assert.equal(s.calls[0]!.timeoutMs, 90_000);
    assert.equal(s.calls[0]!.model, "m1");
    assert.equal(s.calls[0]!.mime, "image/jpeg");
    assert.equal(s.calls[0]!.prompt, "consigne");
    const data = JSON.parse(readFileSync(report, "utf8"));
    assert.equal(data.provider, "ollama");
    assert.equal(data.model, "m1");
    assert.deepEqual(data.profile, { id: "ofpra-person", version: "1" });
    assert.equal(data.seed, 3);
    assert.deepEqual(data.pages, { evaluated: 4, succeeded: 4, failed: 0, failureRate: 0, failures: {} });
    assert.deepEqual(data.persons, { reference: 4, proposed: 4, matched: 4, approximate: 0, missing: 0, extra: 0, notEvaluated: 0 });
    assert.equal(data.fields.birth_date.rate, 1);
    assert.deepEqual(data.durationMs, { total: 400, mean: 100, median: 100, min: 100, max: 100 });
    assert.equal(data.perPage.length, 4);
    assert.deepEqual(data.perPage[0], { file: 1, line: 1, status: "ok", durationMs: 100 });
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("lignes rejetées et échecs : codes et numéros, aucune valeur ni nom ni message", async () => {
  const lines = [
    jsonlLine("img-1", [person(1)]),
    "{ZZCASSE",
    jsonlLine("img-2", [person(2)]),
    jsonlLine("img-3", [person(3)]),
    jsonlLine("img-4", [person(4)]),
    jsonlLine("img-5", [person(5)]),
  ];
  const s = setup((image) => {
    if (image === "img-2") throw Object.assign(new Error("ZZMESSAGE délai dépassé"), { code: "timeout", raw: "ZZBRUT" });
    if (image === "img-3") throw Object.assign(new Error("ZZMESSAGE socket"), { code: "ZZCODE" });
    if (image === "img-4") return [{ surname_firstname: "HORSLISTE" }];
    if (image === "img-5") return [{ ...person(5), birth_date: "2099-12-31" }, { surname_firstname: "ZZEXTRA" }];
    return echo(image);
  }, {}, lines);
  try {
    const code = await runEvalWith([s.file], s.deps);
    assert.equal(code, 0);
    const text = s.out.join("");
    const data = JSON.parse(text);
    assert.deepEqual(data.input, { files: 1, lines: 6, usable: 5, rejected: 1, rejectedLines: [{ file: 1, line: 2, code: "invalid_json" }] });
    assert.deepEqual(data.pages, { evaluated: 5, succeeded: 2, failed: 3, failureRate: 0.6, failures: { timeout: 1, provider: 1, invalid_output: 1 } });
    // Les personnes des trois pages en échec sont comptées à part, pas parmi les manquantes.
    assert.deepEqual(data.persons, { reference: 2, proposed: 3, matched: 2, approximate: 0, missing: 0, extra: 1, notEvaluated: 3 });
    assert.equal(data.fields.birth_date.rate, 0.5);
    assert.equal(s.calls[0]!.baseUrl, undefined);
    assert.equal(s.calls[0]!.model, undefined);
    for (const output of [text, s.err.join("")]) {
      assert.doesNotMatch(output, /ZZ|HORSLISTE|2099|1900-01/);
    }
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("plusieurs fichiers et échantillon reproductible", async () => {
  const s = setup(echo);
  try {
    const second = join(s.dir, "b.jsonl");
    writeFileSync(second, [5, 6, 7, 8].map((n) => jsonlLine(`img-${n}`, [person(n)])).join("\n"));
    const run = async () => {
      s.calls.length = 0;
      s.out.length = 0;
      assert.equal(await runEvalWith([s.file, second, "--sample", "3", "--seed", "11"], s.deps), 0);
      return { images: s.calls.map((c) => c.image.toString()), report: JSON.parse(s.out.join("")) };
    };
    const first = await run();
    const again = await run();
    assert.deepEqual(again.images, first.images);
    assert.equal(first.images.length, 3);
    assert.deepEqual(first.report.sample, { requested: 3, selected: 3, groups: 3 });
    assert.equal(first.report.input.files, 2);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("erreur bloquante : arrêt au premier appel, rapport partiel, code 1", async () => {
  const s = setup(() => {
    throw Object.assign(new Error("ZZMESSAGE"), { code: "unreachable" });
  });
  try {
    assert.equal(await runEvalWith([s.file], s.deps), 1);
    assert.equal(s.calls.length, 1);
    const data = JSON.parse(s.out.join(""));
    assert.equal(data.aborted, "unreachable");
    assert.equal(data.model, "modele-defaut");
    assert.equal(data.pages.failed, 1);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("erreurs d'usage : code 2, aucun appel, aucun rapport", async () => {
  const s = setup(echo);
  try {
    const out = join(s.dir, "rapport.json");
    for (const argv of [
      [],
      [join(s.dir, "absent.jsonl")],
      [s.file, "--inconnue", "1"],
      [s.file, "--sample", "0"],
      [s.file, "--sample", "deux"],
      [s.file, "--seed", "1.5"],
      [s.file, "--timeout", "-1"],
      [s.file, "--provider", "absent"],
      [s.file, "--profile", "absent"],
    ]) {
      assert.equal(await runEvalWith([...argv, "--out", out], s.deps), 2, argv.join(" "));
    }
    assert.equal(s.calls.length, 0);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("aucune ligne exploitable : code 1 et rapport des rejets", async () => {
  const s = setup(echo, {}, ["{", "{}"]);
  try {
    assert.equal(await runEvalWith([s.file], s.deps), 1);
    const data = JSON.parse(s.out.join(""));
    assert.equal(data.input.rejected, 2);
    assert.equal(data.pages.evaluated, 0);
    assert.equal(data.pages.failureRate, null);
    assert.deepEqual(data.durationMs, { total: 0, mean: null, median: null, min: null, max: null });
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("--out ne peut pas désigner une entrée, même sous un autre nom", async () => {
  const s = setup(echo);
  try {
    const before = readFileSync(s.file, "utf8");
    const symbolic = join(s.dir, "symbolique.json");
    const hard = join(s.dir, "dur.json");
    symlinkSync(s.file, symbolic);
    linkSync(s.file, hard);
    const otherCase = join(s.dir, "zzfichier.jsonl"); // le même fichier si le disque ignore la casse
    for (const out of [s.file, symbolic, hard, ...(existsSync(otherCase) ? [otherCase] : [])]) {
      assert.equal(await runEvalWith([s.file, "--out", out], s.deps), 2, out);
      assert.equal(readFileSync(s.file, "utf8"), before, out);
    }
    assert.equal(s.calls.length, 0);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("durées : moyenne et médiane sur les seules pages réussies", async () => {
  const s = setup((image) => {
    if (image !== "img-1") throw Object.assign(new Error("ZZMESSAGE"), { code: "invalid_output" });
    return echo(image);
  });
  try {
    assert.equal(await runEvalWith([s.file], s.deps), 0);
    const { durationMs, perPage } = JSON.parse(s.out.join(""));
    assert.deepEqual([durationMs.mean, durationMs.median, durationMs.min, durationMs.max], [100, 100, 100, 100]);
    // Le total reste celui de toutes les pages.
    assert.equal(durationMs.total, perPage.reduce((sum: number, page: { durationMs: number }) => sum + page.durationMs, 0));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("profil sans champ de nom reconnu : signalé, l'évaluation continue", async () => {
  const s = setup(() => [{ nom: "ZZNOM" }], {}, [jsonlLine("img-1", [{ nom: "ZZNOM" }])]);
  s.deps.loadProfile = () => ({ ...profile, schema: { type: "array", items: { type: "object", properties: { nom: {} } } } });
  try {
    assert.equal(await runEvalWith([s.file], s.deps), 0);
    assert.match(s.err.join(""), /aucun champ de nom/);
    assert.doesNotMatch(s.err.join(""), /ZZ/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("tout fournisseur local reçoit l'adresse Ollama", async () => {
  const s = setup(echo, { VISION_OLLAMA_URL: "http://exemple.invalid:11434" });
  try {
    const provider = { ...s.deps.getProvider("ollama"), id: "ollama-ocr" };
    const code = await runEvalWith([s.file, "--provider", "ollama-ocr"], { ...s.deps, getProvider: () => provider });
    assert.equal(code, 0);
    assert.equal(s.calls[0]!.baseUrl, "http://exemple.invalid:11434");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("l'adresse générique OLLAMA_URL est ignorée : sans VISION_OLLAMA_URL, l'adresse locale par défaut", async () => {
  const s = setup(echo, { OLLAMA_URL: "http://adresse-fictive.invalid:11434" });
  try {
    assert.equal(await runEvalWith([s.file], s.deps), 0);
    assert.equal(s.calls.length, 4);
    // Sans adresse donnée, le fournisseur emploie la sienne (http://localhost:11434).
    for (const call of s.calls) assert.equal(call.baseUrl, undefined);
    assert.doesNotMatch(s.out.join("") + s.err.join(""), /adresse-fictive/);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("fournisseur distant : seule la variable VISION_* donne la clé, un nom générique est ignoré", async () => {
  const STRAY = "CLE-QUI-TRAINE-5Lm8NbV3";
  const KEY = "CLE-FICTIVE-vision-1Pz4XcD7";
  const remote = (s: Setup): EvalDeps => ({ ...s.deps, getProvider: () => ({ ...s.deps.getProvider("ollama"), id: "openai", local: false }) });

  const stray = setup(echo, { OPENAI_API_KEY: STRAY, OLLAMA_URL: "http://adresse-fictive.invalid:11434" });
  try {
    await runEvalWith([stray.file, "--provider", "openai"], remote(stray));
    assert.ok(stray.calls.length > 0);
    for (const call of stray.calls) assert.deepEqual([call.apiKey, call.baseUrl], [undefined, undefined]);
    const printed = stray.out.join("") + stray.err.join("");
    assert.equal(printed.includes(STRAY), false);
    assert.doesNotMatch(printed, /(?<!VISION_)OPENAI_API_KEY/);
  } finally {
    rmSync(stray.dir, { recursive: true, force: true });
  }

  const dedicated = setup(echo, { OPENAI_API_KEY: STRAY, VISION_OPENAI_API_KEY: ` ${KEY}\n` });
  try {
    assert.equal(await runEvalWith([dedicated.file, "--provider", "openai"], remote(dedicated)), 0);
    for (const call of dedicated.calls) assert.equal(call.apiKey, KEY);
    assert.equal((dedicated.out.join("") + dedicated.err.join("")).includes(KEY), false);
  } finally {
    rmSync(dedicated.dir, { recursive: true, force: true });
  }
});
