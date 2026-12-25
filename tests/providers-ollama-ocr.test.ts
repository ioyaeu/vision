import { test } from "node:test";
import assert from "node:assert/strict";
import { getProvider } from "../src/providers/index.ts";
import { IMAGE, closedUrl, fakeServer, isOllamaShow, json, ndjson, request } from "./providers-helpers.ts";
import type { Call, Handler } from "./providers-helpers.ts";

const provider = () => getProvider("ollama-ocr");
const READER = "qwen3-vl:4b-instruct";
const INTERPRETER = "bonsai-2:9b";
const TEXT = "FICHE FICTIVE Nom DURAND Camille relieur";
const ANSWER = '{"nom":"DURAND Camille"}';

interface Setup {
  show?: Record<string, object>;
  transcription?: string;
  answer?: string;
}

// Le lecteur est le premier /api/chat (sans format), l'interprète le second.
function server({ show = {}, transcription = TEXT, answer = ANSWER }: Setup = {}): Handler {
  return (call, res) => {
    if (isOllamaShow(call)) return json(res, 200, show[call.body.model] ?? { capabilities: ["completion", "vision"] });
    const content = call.body.format ? answer : transcription;
    ndjson(res, [{ message: { content } }, { message: { content: "" }, done: true, done_reason: "stop" }]);
  };
}

async function withServer(handler: Handler, run: (url: string, calls: Call[]) => Promise<void>) {
  const fake = await fakeServer(handler);
  try {
    await run(fake.url, fake.calls);
  } finally {
    await fake.close();
  }
}

const chats = (calls: Call[]) => calls.filter((call) => call.path === "/api/chat");

test("fournisseur local, couple par défaut lecteur + interprète", () => {
  assert.equal(provider().local, true);
  assert.equal(provider().defaultModel, `${READER}+${INTERPRETER}`);
});

test("le lecteur transcrit l'image, l'interprète structure la transcription seule", async () => {
  await withServer(server(), async (url, calls) => {
    const result = await provider().extract(request(url));
    assert.deepEqual(result.data, { nom: "DURAND Camille" });
    assert.equal(result.model, `${READER}+${INTERPRETER}`);
    assert.deepEqual(JSON.parse(result.raw), { transcription: TEXT, answer: ANSWER });
    assert.deepEqual(calls.map((call) => [call.path, call.body.model]), [
      ["/api/show", READER], ["/api/show", INTERPRETER], ["/api/chat", READER], ["/api/chat", INTERPRETER],
    ]);
    const [reading, structuring] = chats(calls).map((call) => call.body);
    assert.deepEqual(reading.messages[0].images, [IMAGE.toString("base64")]);
    assert.equal("format" in reading, false);
    assert.equal(reading.messages[0].content.includes("consigne fictive"), false);
    assert.equal("images" in structuring.messages[0], false);
    assert.ok(structuring.messages[0].content.includes("consigne fictive"));
    assert.ok(structuring.messages[0].content.includes(TEXT));
    assert.ok(structuring.format);
  });
});

test("les deux modèles restent chargés d'une page à l'autre", async () => {
  await withServer(server(), async (url, calls) => {
    await provider().extract(request(url));
    assert.deepEqual(chats(calls).map((call) => call.body.keep_alive), ["30m", "30m"]);
  });
});

test("« +image » : l'interprète reçoit aussi la page", async () => {
  await withServer(server(), async (url, calls) => {
    const result = await provider().extract(request(url, { model: `a:1+b:2+image` }));
    assert.equal(result.model, "a:1+b:2+image");
    assert.deepEqual(chats(calls)[1]!.body.messages[0].images, [IMAGE.toString("base64")]);
  });
});

test("thinking désactivé pour un modèle qui sait raisonner", async () => {
  const show = { [INTERPRETER]: { capabilities: ["completion", "vision", "thinking"] } };
  await withServer(server({ show }), async (url, calls) => {
    await provider().extract(request(url));
    const [reading, structuring] = chats(calls).map((call) => call.body);
    assert.equal("think" in reading, false);
    assert.equal(structuring.think, false);
  });
});

test("un modèle mal écrit est refusé sans aucun appel", async () => {
  await withServer(server(), async (url, calls) => {
    for (const model of ["seul:1b", "a+", "+b", "a+b+photo", "a+b+image+c"]) {
      await assert.rejects(provider().extract(request(url, { model })), { code: "provider", message: /lecteur\+interprète/ });
    }
    assert.equal(calls.length, 0);
  });
});

test("modèle « cloud » à l'une ou l'autre place : refusé sans aucun appel", async () => {
  await withServer(server(), async (url, calls) => {
    for (const model of ["a:cloud+b", "a+b:235b-cloud"]) {
      await assert.rejects(provider().extract(request(url, { model })), { code: "provider", message: /cloud/ });
    }
    assert.equal(calls.length, 0);
  });
});

test("interprète relayé sous un autre nom : aucune génération, donc rien ne sort", async () => {
  const show = { [INTERPRETER]: { capabilities: ["completion"], remote_host: "https://ollama.com" } };
  await withServer(server({ show }), async (url, calls) => {
    await assert.rejects(provider().extract(request(url)), { code: "provider", message: /cloud/ });
    assert.equal(chats(calls).length, 0);
  });
});

test("la vision est exigée du lecteur, et de l'interprète seulement avec « +image »", async () => {
  const blind = { capabilities: ["completion"] };
  await withServer(server({ show: { [READER]: blind } }), async (url, calls) => {
    await assert.rejects(provider().extract(request(url)), { code: "provider", message: /vision/ });
    assert.equal(chats(calls).length, 0);
  });
  await withServer(server({ show: { [INTERPRETER]: blind } }), async (url, calls) => {
    await provider().extract(request(url));
    assert.equal(chats(calls).length, 2);
    await assert.rejects(
      provider().extract(request(url, { model: `${READER}+${INTERPRETER}+image` })),
      { code: "provider", message: /vision/ },
    );
    assert.equal(chats(calls).length, 2);
  });
});

test("interprète absent : nommé, et la page n'est pas lue pour rien", async () => {
  const handler: Handler = (call, res) =>
    call.body.model === INTERPRETER && isOllamaShow(call)
      ? json(res, 404, { error: `model '${INTERPRETER}' not found` })
      : server()(call, res);
  await withServer(handler, async (url, calls) => {
    await assert.rejects(provider().extract(request(url)), { code: "model_missing", message: /ollama pull bonsai-2:9b/ });
    assert.equal(chats(calls).length, 0);
  });
});

test("transcription quasi vide : erreur sans appeler l'interprète", async () => {
  await withServer(server({ transcription: "<table> 1. </table>" }), async (url, calls) => {
    await assert.rejects(provider().extract(request(url)), { code: "invalid_output", message: /transcri/ });
    assert.equal(chats(calls).length, 1);
  });
});

test("réponse illisible de l'interprète : la transcription est conservée avec elle", async () => {
  await withServer(server({ answer: "désolé" }), async (url) => {
    await assert.rejects(provider().extract(request(url)), (error: any) => {
      assert.equal(error.code, "invalid_output");
      assert.deepEqual(JSON.parse(error.raw), { transcription: TEXT, answer: "désolé" });
      return true;
    });
  });
});

test("un seul délai pour les deux passes", async () => {
  const handler: Handler = (call, res) => {
    if (call.path === "/api/chat" && call.body.format) return;
    server()(call, res);
  };
  await withServer(handler, async (url) => {
    await assert.rejects(provider().extract(request(url, { timeoutMs: 150 })), { code: "timeout" });
  });
});

test("serveur injoignable", async () => {
  await assert.rejects(provider().extract(request(await closedUrl())), { code: "unreachable" });
});
