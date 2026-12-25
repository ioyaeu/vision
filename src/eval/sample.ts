// Échantillon reproductible : les pages qui partagent un nom sont tirées ensemble.

export interface Selection { indexes: number[]; groups: number }

// mulberry32 : petit générateur pseudo-aléatoire à graine.
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function groupByName(pageKeys: string[][]): number[][] {
  const parent = pageKeys.map((_, index) => index);
  const root = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]!]!;
    return index;
  };
  const owner = new Map<string, number>();
  pageKeys.forEach((keys, page) => {
    for (const key of keys) {
      const other = owner.get(key);
      if (other === undefined) owner.set(key, page);
      else parent[root(page)] = root(other);
    }
  });
  const groups = new Map<number, number[]>();
  pageKeys.forEach((_, page) => {
    const key = root(page);
    const group = groups.get(key);
    if (group) group.push(page);
    else groups.set(key, [page]);
  });
  return [...groups.values()];
}

// Des groupes entiers sont ajoutés jusqu'à atteindre la taille demandée, qui peut donc être dépassée.
export function selectPages(pageKeys: string[][], size: number | undefined, seed: number): Selection {
  const groups = groupByName(pageKeys);
  if (size === undefined || size >= pageKeys.length) {
    return { indexes: pageKeys.map((_, index) => index), groups: groups.length };
  }
  const random = generator(seed);
  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [groups[i], groups[j]] = [groups[j]!, groups[i]!];
  }
  const indexes: number[] = [];
  let count = 0;
  while (indexes.length < size) indexes.push(...groups[count++]!);
  return { indexes: indexes.sort((a, b) => a - b), groups: count };
}
