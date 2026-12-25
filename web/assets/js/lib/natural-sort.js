// Ordre naturel des noms de fichiers : « page2 » avant « page10 ».

const CHUNKS = /\d+|\D+/g;
const isDigits = (text) => text.charCodeAt(0) >= 48 && text.charCodeAt(0) <= 57;

function compareDigits(a, b) {
  const x = a.replace(/^0+(?=\d)/, "");
  const y = b.replace(/^0+(?=\d)/, "");
  if (x.length !== y.length) return x.length - y.length;
  return x < y ? -1 : x > y ? 1 : 0;
}

export function naturalCompare(a, b) {
  const left = String(a).match(CHUNKS) ?? [];
  const right = String(b).match(CHUNKS) ?? [];
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const x = left[index];
    const y = right[index];
    let order;
    if (isDigits(x) && isDigits(y)) order = compareDigits(x, y);
    else if (isDigits(x) !== isDigits(y)) order = isDigits(x) ? -1 : 1;
    else {
      const lx = x.toLowerCase();
      const ly = y.toLowerCase();
      order = lx < ly ? -1 : lx > ly ? 1 : 0;
    }
    if (order !== 0) return order;
  }
  if (left.length !== right.length) return left.length - right.length;
  // Égaux à la casse et aux zéros près : ordre stable et total.
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortByName(items) {
  return [...items].sort((a, b) => naturalCompare(a.name, b.name));
}
