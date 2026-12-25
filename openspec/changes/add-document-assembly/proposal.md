## Why

Un texte suivi ne s'arrête pas aux bords des pages. Dans le recueil d'ordres (« prikaz ») numérisé, un ordre commence sur une page et finit sur la suivante, parfois plus loin. L'extraction se fait page par page : il faut ensuite rassembler chaque ordre en un seul bloc pour en faire un article.

## What Changes

- Un profil `prikaz` : une page rend la liste de ses segments de texte, chacun rattaché à un ordre, avec les indications « suite de la page précédente » et « continue à la page suivante ». Chaque segment porte le texte lu (russe moderne) et, produite dans le même appel, sa réécriture en orthographe d'avant la réforme.
- Une étape d'assemblage, générique : pour un profil qui déclare une clé de regroupement et un champ de texte, les segments des pages successives sont réunis en blocs.
- Une étape de transformation d'un bloc, déclarée par le profil (réécriture, résumé, traduction) : un mécanisme générique, que `prikaz` n'emploie plus depuis sa version 1.1.0. La réécriture en orthographe ancienne y est faite à la lecture de chaque page, pour deux raisons : elle se vérifie face à l'image de la page, ce que l'écran des blocs ne permet pas, et elle ne coûte pas un second appel par bloc.
- Un écran pour lire les blocs assemblés d'un document et les exporter.

Hors périmètre : l'envoi vers WordPress (connecteur, changement suivant), la traduction.

## Capabilities

### New Capabilities

- `document-assembly` : regroupement des segments de pages successives en blocs.

### Modified Capabilities

- `extraction-profiles` : un profil peut déclarer ses règles d'assemblage.

## Impact

Nouveau profil `profiles/prikaz/`. `src/assembly/` (nouveau), `src/api/`, `web/`. S'appuie sur le contexte entre pages (données et fin de texte de la page précédente, relecture d'abord).
