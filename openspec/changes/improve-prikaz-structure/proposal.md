## Why

Un ordre long du recueil court sur une trentaine de pages et porte des intertitres de trois niveaux, des listes numérotées en chiffres romains, en chiffres arabes et en lettres, des italiques et des remarques mises en avant. À la lecture, le modèle ouvrait un segment à chaque intertitre ; l'assemblage en faisait une vingtaine de blocs sans numéro, donc autant d'articles, et toute la mise en forme était perdue. L'article publié commençait de plus par le texte en orthographe d'origine, dans les trois langues, avant la langue du site.

## What Changes

- **Assemblage** : une règle `openUntilClosed`, déclarée par le profil. Seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos ; il est clos dès qu'un de ses segments porte un champ de fin (pour `prikaz` : date, lieu ou signature, l'un des trois suffit). Un en-tête qui arrive avant toute fin ouvre quand même son bloc, et le précédent est marqué incertain. Sans la règle, rien ne change.
- **Mise en forme** : une règle `markup: "markdown"`. Les textes des segments et des traductions portent un sous-ensemble fermé de Markdown (titres `#`, `##`, `###`, `*italique*`, `**gras**`, citation `>`, échappement `\`) ; les listes restent du texte, avec leurs marques imprimées. La jointure entre deux pages garde un titre ou une citation en tête de ligne.
- **Profil `prikaz` 1.4.0** : un segment par ordre, jamais par section ; consigne de lecture et consignes de traduction en conséquence ; `signature` ajoutée aux champs de fin.
- **Publication** : le service convertit ce Markdown en HTML, après échappement de tout le texte. Le gabarit reçoit une partie repliée (`details`). Forme des articles de `prikaz` : sites français et anglais, la langue du site seule ; site russe, le russe moderne d'abord, puis l'orthographe d'origine repliée à la suite.
- **Signature** (profil `prikaz` 1.5.0) : la signature d'un ordre, sortie du texte à la lecture, n'apparaissait dans aucun article et n'existait qu'en russe moderne. Un champ `signature_old` la donne en orthographe d'origine ; les deux sont gardés avec le bloc ; les traductions la rendent (sortie `signature`) ; le gabarit la pose en dernier paragraphe de chaque texte, à droite.
- **Interface** : les textes en Markdown se lisent mis en forme (ordres, traductions, aperçu de publication) ; à la relecture d'une page, chaque champ en Markdown a une bascule « Aperçu / Modifier ».

Hors périmètre : la traduction par sections des ordres très longs ; un éditeur riche (la saisie reste du Markdown brut) ; la reprise des articles déjà en ligne sous l'ancienne forme (faite à la main par l'utilisateur) ; toute relance de pages déjà lues.

## Capabilities

### Modified Capabilities

- `document-assembly` : bloc ouvert jusqu'à sa fin, jointure qui respecte le balisage.
- `extraction-profiles` : un profil déclare `openUntilClosed` et `markup`.
- `publishing` : Markdown converti en HTML sûr, partie repliée du gabarit, nouvelle forme des articles.
- `review-ui` : textes mis en forme en lecture, bascule « Aperçu / Modifier » à la relecture.

## Impact

`src/assembly/`, `src/publishing/` (`markdown.ts`, `escape.ts`, `template.ts`), `src/profiles/`, `src/types.ts`, `profiles/prikaz/`, `web/assets/` (un module d'analyse partagé avec le service, un module d'affichage, la bascule, styles, libellés). Aucune dépendance nouvelle. Aucune migration de base : les blocs sont recalculés à chaque demande. Les pages déjà lues ne sont pas relancées ; leurs blocs se recomposent d'eux-mêmes, et les traductions des anciens blocs de section ne sont plus rattachées à rien.
