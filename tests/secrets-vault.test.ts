// Coffre de clés : chiffrement authentifié lié au nom, clé maître de l'environnement ou d'un fichier.
// Toutes les valeurs sont fictives.
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { VaultError, decrypt, describe as describeSecret, encrypt, loadMasterKey } from "../src/secrets/vault.ts";

const MASTER = Buffer.alloc(32, 7);
const OTHER = Buffer.alloc(32, 8);
const SECRET = "SECRET-fictif-4Tq9LmN8pR2x";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "vision-vault-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// L'erreur ne reprend ni la valeur, ni le chiffré, ni la clé maître.
function silent(error: unknown, ...forbidden: string[]): boolean {
  const text = inspect(error, { depth: 6 }) + JSON.stringify(error);
  return !forbidden.some((value) => text.includes(value));
}

describe("chiffrement", () => {
  test("aller-retour, y compris vide et non ASCII", () => {
    for (const value of [SECRET, "", "clé accentuée é€ 密钥", "x".repeat(5000)]) {
      const blob = encrypt(MASTER, "gemini", value);
      assert.equal(typeof blob, "string");
      assert.equal(decrypt(MASTER, "gemini", blob), value);
    }
  });

  test("format versionné, sans la valeur en clair", () => {
    const blob = encrypt(MASTER, "openai", SECRET);
    assert.match(blob, /^v1\./);
    assert.equal(blob.includes(SECRET), false);
    assert.equal(blob.includes(Buffer.from(SECRET).toString("base64")), false);
    assert.equal(blob.includes(Buffer.from(SECRET).toString("base64url")), false);
  });

  test("nonce aléatoire : deux chiffrés de la même valeur diffèrent", () => {
    const blobs = new Set(Array.from({ length: 20 }, () => encrypt(MASTER, "gemini", SECRET)));
    assert.equal(blobs.size, 20);
    const nonces = new Set([...blobs].map((blob) => blob.split(".")[1]));
    assert.equal(nonces.size, 20);
  });

  test("un chiffré copié sous un autre nom est refusé", () => {
    const blob = encrypt(MASTER, "gemini", SECRET);
    assert.throws(() => decrypt(MASTER, "openai", blob), (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal(error.code, "integrity");
      return silent(error, SECRET, blob);
    });
  });

  test("clé maître erronée : erreur nette, valeur jamais reprise", () => {
    const blob = encrypt(MASTER, "gemini", SECRET);
    assert.throws(() => decrypt(OTHER, "gemini", blob), (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal(error.code, "integrity");
      assert.match(error.message, /gemini/);
      return silent(error, SECRET, blob, OTHER.toString("base64"), OTHER.toString("hex"));
    });
  });

  test("chiffré altéré, où que ce soit : refusé", () => {
    const blob = encrypt(MASTER, "gemini", SECRET);
    const parts = blob.split(".");
    for (let index = 1; index < parts.length; index += 1) {
      const bytes = Buffer.from(parts[index]!, "base64url");
      bytes[0]! ^= 1;
      const altered = parts.with(index, bytes.toString("base64url")).join(".");
      assert.throws(() => decrypt(MASTER, "gemini", altered), (error: unknown) => {
        assert.ok(error instanceof VaultError, `partie ${index}`);
        return silent(error, SECRET, altered);
      });
    }
  });

  test("étiquette d'authentification tronquée : refusée", () => {
    const parts = encrypt(MASTER, "gemini", SECRET).split(".");
    const short = Buffer.from(parts.at(-1)!, "base64url").subarray(0, 4).toString("base64url");
    assert.throws(() => decrypt(MASTER, "gemini", parts.with(-1, short).join(".")), VaultError);
  });

  test("format inconnu ou illisible : erreur de format, sans reprendre l'entrée", () => {
    const blob = encrypt(MASTER, "gemini", SECRET);
    for (const bad of ["", "pas-un-chiffre", blob.replace(/^v1/, "v9"), `${blob}.zz`, "v1.a.b", SECRET]) {
      assert.throws(() => decrypt(MASTER, "gemini", bad), (error: unknown) => {
        assert.ok(error instanceof VaultError);
        assert.equal(error.code, "format");
        return bad === "" || silent(error, bad);
      });
    }
    assert.throws(() => decrypt(MASTER, "gemini", 42 as unknown as string), VaultError);
  });

  test("clé maître de mauvaise taille ou nom vide : refusés avant tout chiffrement", () => {
    assert.throws(() => encrypt(Buffer.alloc(16), "gemini", SECRET), (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal(error.code, "master_key");
      return silent(error, SECRET);
    });
    assert.throws(() => decrypt(Buffer.alloc(31), "gemini", encrypt(MASTER, "gemini", SECRET)), VaultError);
    assert.throws(() => encrypt(MASTER, "", SECRET), VaultError);
  });
});

describe("describe", () => {
  test("présence et quatre derniers caractères seulement", () => {
    assert.deepEqual(describeSecret(SECRET), { present: true, lastFour: "pR2x" });
  });

  test("une valeur trop courte n'est pas dévoilée", () => {
    assert.deepEqual(describeSecret("abcd"), { present: true, lastFour: "" });
    assert.deepEqual(describeSecret("abcdefgh"), { present: true, lastFour: "" });
  });
});

describe("clé maître", () => {
  const RAW = randomBytes(32);

  test("VISION_SECRET_KEY en base64, base64url ou hexadécimal", () => {
    for (const text of [RAW.toString("base64"), RAW.toString("base64url"), RAW.toString("hex"), ` ${RAW.toString("hex").toUpperCase()}\n`]) {
      const key = loadMasterKey({ env: { VISION_SECRET_KEY: text }, dataDir: dir });
      assert.deepEqual(key, RAW);
    }
    assert.deepEqual(readdirSync(dir), [], "aucun fichier n'est créé quand la variable est définie");
  });

  test("VISION_SECRET_KEY invalide : erreur explicite, valeur non citée, aucun repli sur le fichier", () => {
    const bad = [
      "trop-court",
      randomBytes(16).toString("hex"),
      randomBytes(31).toString("base64"),
      randomBytes(33).toString("base64"),
      `${RAW.toString("base64").slice(0, -2)}!!`,
      "z".repeat(64),
    ];
    for (const text of bad) {
      assert.throws(() => loadMasterKey({ env: { VISION_SECRET_KEY: text }, dataDir: dir }), (error: unknown) => {
        assert.ok(error instanceof VaultError, text);
        assert.equal(error.code, "master_key");
        assert.match(error.message, /VISION_SECRET_KEY/);
        assert.match(error.message, /32 octets/);
        return silent(error, text);
      });
    }
    assert.deepEqual(readdirSync(dir), []);
  });

  test("sans variable : secret.key créé en mode 600, puis relu à l'identique", () => {
    const first = loadMasterKey({ env: {}, dataDir: dir });
    assert.equal(first.length, 32);
    assert.deepEqual(readdirSync(dir), ["secret.key"], "aucun fichier temporaire ne reste");
    if (process.platform !== "win32") assert.equal(statSync(join(dir, "secret.key")).mode & 0o777, 0o600);
    assert.deepEqual(loadMasterKey({ env: {}, dataDir: dir }), first);
    assert.deepEqual(loadMasterKey({ env: { VISION_SECRET_KEY: "  " }, dataDir: dir }), first, "variable vide : comme absente");
    assert.notDeepEqual(loadMasterKey({ env: {}, dataDir: mkdtempSync(join(dir, "autre-")) }), first);
  });

  test("le dossier de données est créé au besoin", () => {
    const nested = join(dir, "a", "b");
    assert.equal(loadMasterKey({ env: {}, dataDir: nested }).length, 32);
    assert.deepEqual(readdirSync(nested), ["secret.key"]);
  });

  test("un fichier existant n'est jamais écrasé, même illisible", () => {
    const path = join(dir, "secret.key");
    writeFileSync(path, "contenu-abime", { mode: 0o600 });
    assert.throws(() => loadMasterKey({ env: {}, dataDir: dir }), (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal(error.code, "master_key");
      return silent(error, "contenu-abime");
    });
    assert.equal(readFileSync(path, "utf8"), "contenu-abime");
  });

  test("la clé du fichier déchiffre ce qu'elle a chiffré, celle d'un autre dossier non", () => {
    const blob = encrypt(loadMasterKey({ env: {}, dataDir: dir }), "mistral", SECRET);
    assert.equal(decrypt(loadMasterKey({ env: {}, dataDir: dir }), "mistral", blob), SECRET);
    const elsewhere = loadMasterKey({ env: {}, dataDir: join(dir, "ailleurs") });
    assert.throws(() => decrypt(elsewhere, "mistral", blob), { code: "integrity" });
  });
});
