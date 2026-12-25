// Dimensions d'une image lues dans son en-tête (PNG, JPEG, WebP), sans la décoder et sans dépendance :
// la borne de pixels est vérifiée dès la soumission, avant que quoi que ce soit ne décompresse l'image.

/** Au-delà (environ 100 Mpx), une image n'est ni enregistrée ni préparée : la décoder demanderait des gigaoctets. */
export const MAX_IMAGE_PIXELS = 100_000_000;

export interface Dimensions { width: number; height: number }

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Marqueurs JPEG qui portent les dimensions (SOF0 à SOF15, hors DHT, JPG et DAC).
const isFrameMarker = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function png(bytes: Buffer): Dimensions | null {
  if (bytes.length < 24 || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpeg(bytes: Buffer): Dimensions | null {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { // octet de remplissage
      offset += 1;
      continue;
    }
    // Marqueurs sans longueur : début, fin, reprises.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // fin ou données : pas de dimensions avant
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (isFrameMarker(marker)) {
      if (offset + 9 > bytes.length) return null;
      return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

function webp(bytes: Buffer): Dimensions | null {
  if (bytes.length < 25) return null;
  const kind = bytes.toString("latin1", 12, 16);
  if (kind !== "VP8L" && bytes.length < 30) return null;
  if (kind === "VP8X") return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (kind === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (kind === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

/** null : format non reconnu ou en-tête incomplet (la borne est alors revérifiée au décodage). */
export function readDimensions(bytes: Buffer): Dimensions | null {
  try {
    if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return png(bytes);
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
    if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return webp(bytes);
  } catch {
    // en-tête tronqué
  }
  return null;
}

/** Dimensions de l'image si elles dépassent la borne de pixels ; null sinon, ou si elles sont illisibles. */
export function oversized(bytes: Buffer): Dimensions | null {
  const size = readDimensions(bytes);
  return size && size.width * size.height > MAX_IMAGE_PIXELS ? size : null;
}

export const describeLimit = (size: Dimensions) =>
  `${size.width} × ${size.height} pixels, maximum ${MAX_IMAGE_PIXELS / 1_000_000} millions de pixels`;
