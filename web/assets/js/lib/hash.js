// Empreinte SHA-256 et encodage base64, calculés dans le navigateur.

const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, "0"));

/** Empreinte en hexadécimal minuscule, la même que celle du service. */
export async function sha256Hex(data) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  let text = "";
  for (const byte of digest) text += HEX[byte];
  return text;
}

/** Base64 d'un tableau d'octets, par morceaux pour ne pas saturer la pile d'appels. */
export function toBase64(bytes) {
  const CHUNK = 0x8000 - (0x8000 % 3);
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    text += btoa(String.fromCharCode.apply(null, bytes.subarray(offset, offset + CHUNK)));
  }
  return text;
}
