// Coffre de clés d'API : fonctions pures, sans base. AES-256-GCM, un nonce aléatoire par valeur, et le
// nom de la valeur en données authentifiées : un chiffré copié sous un autre nom est refusé.
// Format : « v1.<nonce>.<chiffré>.<étiquette> », chaque partie en base64url.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export type VaultErrorCode = "master_key" | "format" | "integrity";

export class VaultError extends Error {
  code: VaultErrorCode;

  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

const VERSION = "v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_VARIABLE = "VISION_SECRET_KEY";
const KEY_FILE = "secret.key";
// En deçà, les quatre derniers caractères dévoileraient une trop grande part de la valeur.
const MIN_LENGTH_FOR_LAST_FOUR = 12;

const BASE64URL = /^[A-Za-z0-9_-]*$/;

// Le nom et la version sont liés au chiffré sans y être écrits.
const associatedData = (name: string) => Buffer.from(`vision-secret:${VERSION}:${name}`, "utf8");

function checkArguments(masterKey: Buffer, name: string): void {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== KEY_BYTES) {
    throw new VaultError("master_key", `Clé maître invalide : ${KEY_BYTES} octets sont attendus.`);
  }
  if (typeof name !== "string" || name === "") throw new VaultError("format", "Un secret doit porter un nom.");
}

export function encrypt(masterKey: Buffer, name: string, plaintext: string): string {
  checkArguments(masterKey, name);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", masterKey, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(associatedData(name));
  const sealed = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, nonce, sealed, cipher.getAuthTag()]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

// Les messages ne reprennent jamais le chiffré, la valeur ni la clé maître.
export function decrypt(masterKey: Buffer, name: string, blob: string): string {
  checkArguments(masterKey, name);
  const unreadable = () => new VaultError("format", `Secret « ${name} » : format de chiffré inconnu.`);
  if (typeof blob !== "string") throw unreadable();
  const parts = blob.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION || !parts.every((part) => BASE64URL.test(part))) throw unreadable();
  const [nonce, sealed, tag] = parts.slice(1).map((part) => Buffer.from(part, "base64url")) as [Buffer, Buffer, Buffer];
  // Étiquette entière exigée : une étiquette tronquée affaiblirait l'authentification.
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) throw unreadable();

  try {
    const decipher = createDecipheriv("aes-256-gcm", masterKey, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(associatedData(name));
    decipher.setAuthTag(tag);
    // Rien n'est rendu avant final() : un texte non authentifié ne sort jamais d'ici.
    const clear = Buffer.concat([decipher.update(sealed), decipher.final()]);
    return clear.toString("utf8");
  } catch {
    throw new VaultError(
      "integrity",
      `Secret « ${name} » illisible : clé maître différente de celle du chiffrement, ou valeur altérée. Saisissez-le de nouveau.`,
    );
  }
}

// Ce que l'API peut dire d'une clé enregistrée, sans jamais la rendre.
export function describe(plaintext: string): { present: true; lastFour: string } {
  return { present: true, lastFour: plaintext.length >= MIN_LENGTH_FOR_LAST_FOUR ? plaintext.slice(-4) : "" };
}

// 32 octets en hexadécimal (64 caractères) ou en base64, classique ou « url », avec ou sans « = ».
function parseKey(text: string): Buffer | null {
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, "hex");
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) return null;
  const key = Buffer.from(text, "base64"); // accepte aussi l'alphabet « url »
  return key.length === KEY_BYTES ? key : null;
}

function readKeyFile(path: string): Buffer | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new VaultError("master_key", `Fichier de clé ${path} illisible (${(error as NodeJS.ErrnoException).code ?? "erreur"}).`);
  }
  const key = parseKey(text.trim());
  if (!key) {
    throw new VaultError(
      "master_key",
      `Fichier de clé ${path} invalide : ${KEY_BYTES} octets en base64 sont attendus. Il n'est pas remplacé : restaurez-le, ou supprimez-le et ressaisissez les clés d'API.`,
    );
  }
  return key;
}

// Clé de chiffrement du coffre : VISION_SECRET_KEY, sinon le fichier secret.key du dossier de données,
// créé au premier appel. Une variable définie mais invalide est une erreur, jamais un repli sur le fichier.
export function loadMasterKey({ env, dataDir }: { env: NodeJS.ProcessEnv; dataDir: string }): Buffer {
  const fromEnv = env[KEY_VARIABLE]?.trim();
  if (fromEnv) {
    const key = parseKey(fromEnv);
    if (!key) {
      throw new VaultError("master_key", `${KEY_VARIABLE} invalide : ${KEY_BYTES} octets en base64 ou en hexadécimal sont attendus.`);
    }
    return key;
  }

  const path = join(dataDir, KEY_FILE);
  const existing = readKeyFile(path);
  if (existing) return existing;

  mkdirSync(dataDir, { recursive: true });
  // Création atomique : le fichier est écrit à part puis lié sous son nom. Le lien échoue si le nom
  // existe déjà (autre processus plus rapide) : rien n'est écrasé et la clé du premier est relue.
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeSync(descriptor, `${randomBytes(KEY_BYTES).toString("base64")}\n`);
  } finally {
    closeSync(descriptor);
  }
  try {
    linkSync(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new VaultError("master_key", `Impossible de créer ${path} (${(error as NodeJS.ErrnoException).code ?? "erreur"}).`);
    }
  } finally {
    unlinkSync(temporary);
  }
  const created = readKeyFile(path);
  if (!created) throw new VaultError("master_key", `Fichier de clé ${path} disparu pendant sa création.`);
  return created;
}
