// Un modèle qui décroche répète le même motif jusqu'au plafond : « de de de », des blancs sans fin ou
// la même fiche. On cherche un motif périodique à la fin du texte pour arrêter sans attendre.
// Le contrôle de diversité des mots de l'extension n'est pas repris : sur un JSON légitime (mêmes clés,
// nombreux null) il signalerait de fausses boucles.
const MAX_PERIOD = 1500;
const MIN_SPAN = 200;
const MIN_REPEATS = 8;

export function findRepetition(text: string): { period: number; span: number } | null {
  for (let period = 1; period <= MAX_PERIOD; period += 1) {
    const span = Math.max(MIN_SPAN, period * MIN_REPEATS);
    if (span > text.length) break;
    const first = text.length - span + period;
    let index = text.length - 1;
    while (index >= first && text[index] === text[index - period]) index -= 1;
    if (index < first) return { period, span };
  }
  return null;
}
