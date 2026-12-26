// Détection des sites d'un réseau WordPress : XML-RPC minimal, langue de chaque site, rubriques. Faux site
// local, données fictives ; rien ne sort de la boucle locale.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, test } from "node:test";
import { WordPressError, createWordPressClient } from "../src/publishing/wordpress.ts";
import { XmlRpcError, buildCall, escapeXml, parseResponse } from "../src/publishing/xmlrpc.ts";
import { fakeWordPress } from "./wordpress-fake.ts";
import type { FakeWordPress } from "./wordpress-fake.ts";

const fakes: FakeWordPress[] = [];
const closers: (() => void)[] = [];
after(async () => {
  for (const fake of fakes) await fake.close();
  for (const close of closers) close();
});
async function site(options: Parameters<typeof fakeWordPress>[0] = {}) {
  const fake = await fakeWordPress(options);
  fakes.push(fake);
  const client = (token = fake.token) => createWordPressClient({ baseUrl: fake.url, account: fake.account, token, allowLoopbackHttp: true, timeoutMs: 2000 });
  return { fake, client };
}

describe("XML-RPC minimal", () => {
  test("requête : chaque valeur est échappée, aucune balise ne peut en sortir", () => {
    const call = buildCall("wp.getUsersBlogs", ["scribe", `a<b>&"'</string><x>\u0000`]);
    assert.equal(call, `<?xml version="1.0" encoding="UTF-8"?><methodCall><methodName>wp.getUsersBlogs</methodName><params><param><value><string>scribe</string></value></param><param><value><string>a&lt;b&gt;&amp;&quot;&apos;&lt;/string&gt;&lt;x&gt;</string></value></param></params></methodCall>`);
    assert.equal(escapeXml("\u0001ok\uffff"), "ok");
    assert.throws(() => buildCall("wp.x</methodName>", []), XmlRpcError);
  });

  test("réponse : tableaux, structures, textes, entiers, booléens ; entités décodées une seule fois", () => {
    const xml = `<?xml version="1.0"?><methodResponse><params><param><value><array><data>
      <value><struct>
        <member><name>blogid</name><value><string>2</string></value></member>
        <member><name>blogName</name><value>Сайт &amp;amp; &#233;t&#xe9; &lt;b&gt;</value></member>
        <member><name>isAdmin</name><value><boolean>1</boolean></value></member>
        <member><name>n</name><value><int>42</int></value></member>
        <member><name>__proto__</name><value><string>x</string></value></member>
        <member><name>raw</name><value><string><![CDATA[a < b &amp; c]]></string></value></member>
      </struct></value>
    </data></array></value></param></params></methodResponse>`;
    const [first] = parseResponse(xml) as Record<string, unknown>[];
    assert.deepEqual({ ...first }, { blogid: "2", blogName: "Сайт &amp; été <b>", isAdmin: true, n: 42, ["__proto__"]: "x", raw: "a < b &amp; c" });
    assert.equal(({} as { x?: unknown }).x, undefined);
  });

  test("faute du site : son code, jamais son texte ; réponses refusées", () => {
    const fault = `<methodResponse><fault><value><struct><member><name>faultCode</name><value><int>403</int></value></member><member><name>faultString</name><value><string>Incorrect password SECRET</string></value></member></struct></value></fault></methodResponse>`;
    assert.throws(() => parseResponse(fault), (error: XmlRpcError) => error.fault === 403 && !error.message.includes("SECRET"));
    // Aucune déclaration de type ni d'entité : rien n'est résolu.
    assert.throws(() => parseResponse(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><methodResponse><params><param><value>&e;</value></param></params></methodResponse>`), /type de document/);
    // Une entité inconnue reste du texte.
    assert.equal(parseResponse("<methodResponse><params><param><value><string>&e; &copy;</string></value></param></params></methodResponse>"), "&e; &copy;");
    for (const bad of ["", "pas du xml", "<html><body>404</body></html>", "<methodResponse><params><param><value><string>x</value></param></params></methodResponse>", "<methodResponse>"]) {
      assert.throws(() => parseResponse(bad), XmlRpcError, bad);
    }
    assert.throws(() => parseResponse(`<methodResponse>${"<a>".repeat(60)}${"</a>".repeat(60)}</methodResponse>`), /profonde/);
    assert.throws(() => parseResponse(`<methodResponse>${" ".repeat(1024 * 1024)}</methodResponse>`), /volumineuse/);
  });
});

describe("détection des sites d'un réseau", () => {
  test("wp.getUsersBlogs : identifiant, nom et chemin de chaque site, compte et jeton dans le corps seulement", async () => {
    const { fake, client } = await site();
    const sites = await client().listSites();
    assert.deepEqual(sites, [
      { blogId: 1, name: "Site fictif (fr)", path: "" }, { blogId: 2, name: "Site fictif (ru)", path: "/ru" }, { blogId: 3, name: "Site fictif (en)", path: "/en" },
    ]);
    const calls = fake.calls.filter((call) => call.path === "/xmlrpc.php");
    assert.deepEqual(calls.map((call) => call.method), ["POST", "POST"]);
    assert.ok(calls.every((call) => call.headers.authorization === undefined), "pas d'en-tête d'authentification : XML-RPC porte le compte dans son corps");
    assert.match(calls[0]!.raw, /system\.listMethods/);
    assert.match(calls[1]!.raw, /<methodName>wp\.getUsersBlogs<\/methodName>/);
  });

  test("un site d'une autre origine n'est jamais proposé", async () => {
    const { fake, client } = await site();
    fake.foreignSite = "https://ailleurs.example/";
    assert.deepEqual((await client().listSites()).map((found) => found.blogId), [1, 2, 3]);
  });

  test("jeton refusé, XML-RPC désactivé ou absent : erreurs explicites, sans le jeton", async () => {
    const { fake, client } = await site();
    fake.echoCredentials = true;
    await assert.rejects(client("mauvais jeton SECRET").listSites(), (error: WordPressError) => error.code === "auth" && !error.message.includes("SECRET"));
    fake.xmlrpc = "disabled";
    await assert.rejects(client().listSites(), (error: WordPressError) => error.code === "no_listing" && /ne permet pas de lister ses sites/.test(error.message));
    fake.xmlrpc = "missing";
    await assert.rejects(client().listSites(), (error: WordPressError) => error.code === "no_listing");
    fake.xmlrpc = "no_method";
    await assert.rejects(client().listSites(), (error: WordPressError) => error.code === "no_listing");
    fake.xmlrpc = "on";
    // Redirection vers un autre hôte : jamais suivie, le compte n'y part pas.
    fake.redirectTo = "https://ailleurs.example/xmlrpc.php";
    await assert.rejects(client().listSites(), (error: WordPressError) => error.code === "redirect");
  });

  test("identifiant de site rendu sous une autre forme qu'un texte ou un nombre : ce site est ignoré, sans erreur", async () => {
    const member = (name: string, value: string) => `<member><name>${name}</name><value>${value}</value></member>`;
    let address = "";
    const blog = (blogid: string, path: string) => `<value><struct>${member("blogid", blogid)}${member("url", `<string>${address}${path}/</string>`)}${member("blogName", "<string>Site fictif</string>")}</struct></value>`;
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const listing = Buffer.concat(chunks).toString("utf8").includes("system.listMethods");
      res.setHeader("content-type", "text/xml");
      res.end(`<?xml version="1.0"?><methodResponse><params><param><value><array><data>${listing
        ? "<value><string>wp.getUsersBlogs</string></value>"
        : [blog(`<struct>${member("id", "<int>1</int>")}</struct>`, ""), blog("<array><data><value><int>2</int></value></data></array>", "/ru"),
          blog("<boolean>1</boolean>", "/de"), blog("<string>3</string>", "/en"), blog("<int>4</int>", "/it")].join("")
      }</data></array></value></param></params></methodResponse>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => { server.closeAllConnections(); server.close(); });
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = createWordPressClient({ baseUrl: address, account: "a", token: "b", allowLoopbackHttp: true, timeoutMs: 2000 });
    assert.deepEqual((await client.listSites()).map((found) => [found.blogId, found.path]), [[3, "/en"], [4, "/it"]]);
  });

  test("réponse démesurée : coupée, rien n'en est gardé", async () => {
    const server = createServer((_req, res) => res.end(`<methodResponse>${"x".repeat(200_000)}`));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => { server.closeAllConnections(); server.close(); });
    const client = createWordPressClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, account: "a", token: "b", allowLoopbackHttp: true, maxResponseBytes: 1000 });
    await assert.rejects(client.listSites(), (error: WordPressError) => error.code === "invalid_response");
  });

  test("langue d'un site : attribut lang de sa page d'accueil, lue sans authentification, réduite à son code", async () => {
    const { fake, client } = await site();
    assert.deepEqual([await client().homeLanguage(""), await client().homeLanguage("/ru"), await client().homeLanguage("/en")], ["fr", "ru", "en"]);
    const homes = fake.calls.filter((call) => /^\/(ru\/|en\/)?$/.test(call.path));
    assert.deepEqual(homes.map((call) => call.path), ["/", "/ru/", "/en/"]);
    assert.ok(homes.every((call) => call.headers.authorization === undefined), "requête publique, sans jeton");
    // Page sans attribut lisible, site en panne, redirection ailleurs : la langue reste à choisir.
    fake.homeLang = { ru: null };
    assert.equal(await client().homeLanguage("/ru"), null);
    fake.failNext((call) => call.path === "/en/", 500);
    assert.equal(await client().homeLanguage("/en"), null);
    fake.redirectTo = "https://ailleurs.example/";
    assert.equal(await client().homeLanguage(""), null);
  });

  test("rubriques d'un site : noms et rubriques mères, pour les proposer", async () => {
    const { fake, client } = await site();
    fake.category("ru", "Приказы");
    fake.category("ru", "1928", "Приказы");
    assert.deepEqual(await client().listCategories("/ru"), [{ name: "Non classé" }, { name: "Приказы" }, { name: "1928", parent: "Приказы" }]);
  });
});
