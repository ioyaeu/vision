## Context

Le service transmet à chaque page les données de la précédente et les 300 derniers caractères de son texte, en préférant la relecture. Le recueil compte 277 pages ; chaque ordre porte un en-tête (« Приказъ № 7 »), souvent une date et un lieu, puis son texte.

## Goals / Non-Goals

Goals : un bloc de texte par ordre, fidèle, dans l'ordre du recueil ; savoir où un bloc est incertain.
Non-Goals : corriger le texte, deviner un ordre manquant.

## Decisions

### D1. Le modèle dit « suite » et « continue », le service attribue l'identifiant
Chaque segment rendu par le modèle porte deux booléens : `continues_previous` (vrai seulement pour le premier segment d'une page, quand elle commence au milieu d'un ordre) et `continues_next` (vrai seulement pour le dernier segment, quand le texte de l'ordre n'est pas terminé sur la page). Les quatre combinaisons disent tout : ordre entier (faux, faux), début (faux, vrai), milieu (vrai, vrai), fin (vrai, faux) ; une page peut porter la fin d'un ordre, des ordres entiers, puis le début d'un autre. S'il a un en-tête, le segment porte son numéro tel qu'il est écrit.
L'identifiant du bloc est attribué par le service : le travail de la page qui l'ouvre et le rang du segment dans cette page (`j12-s2`), jamais le rang de la page, qui change quand on en supprime une. Un résultat gardé à côté d'un bloc est rattaché à l'identité du segment d'ouverture (son en-tête, sinon son texte) : il ne passe jamais à un autre bloc.
Alternative écartée : demander au modèle de recopier l'identifiant de l'ordre précédent. Un petit modèle le recopie mal ou l'invente, et l'erreur se propage à toutes les pages suivantes. Des booléens sont plus sûrs, et le calcul reste vérifiable.
Alternative écartée : un seul booléen « suite ». La fin d'un bloc se devinait alors à la ponctuation, ce qui ne distingue pas un ordre terminé d'une phrase finie en bas de page.

### D2. L'assemblage est une vue calculée
Les blocs sont recalculés à partir des pages (relecture si elle existe, sinon proposition) à chaque demande : corriger une page corrige le bloc, sans état à resynchroniser. Rien n'est stocké en double.
Avec les essais multiples (add-compare-and-measure), « la proposition » d'une page est celle de son **essai retenu**, et l'état de la page pour l'assemblage est celui de cet essai : en erreur ou annulé, la page manque, même si un autre essai a abouti ; une relance en attente, en cours ou en erreur à côté d'un essai retenu terminé ne change rien. Retenir un autre essai, ou supprimer l'essai retenu, change le texte du bloc à la demande suivante ; l'empreinte gardée avec chaque transformation suffit à la dire périmée, sans autre mécanisme. La provenance d'une partie reste le travail (la page), jamais l'essai.
Dans la file, les essais de pages passent toujours avant les transformations ; une transformation relit son bloc au moment où elle est prise.
Base : les essais multiples sont la version 6 du schéma, les transformations la version 7. Une base d'essai qui aurait reçu les transformations sous le numéro 6 sans la table des essais est convertie à l'ouverture (c'est l'absence de la table `attempts` qui déclenche la conversion), ses résultats gardés.
Alternative écartée : enregistrer les blocs, qui deviendraient faux à la première correction.

### D3. Règles déclarées par le profil
`profile.json` : `assembly: { textField, continuesField, continuesNextField, keyFields, headingFields, closingFields, extraTextFields, joiner }`.
- `headingFields` (ici `["number"]`, par défaut le premier de `keyFields`) : ce qui OUVRE un bloc. Un segment est une suite s'il se dit « suite » et qu'aucun champ d'en-tête n'est renseigné, quels que soient ses autres champs : une suite qui porte la date et le lieu de fin d'ordre reste une suite.
- `keyFields` (numéro, date, lieu) : ce qui TITRE un bloc. Pour chaque champ, la première valeur non vide parmi les parties, dans l'ordre : le numéro vient du début, la date et le lieu de la fin. Deux valeurs différentes pour un même champ : bloc incertain, la première est gardée.
- `closingFields` (date, lieu) : champs dont la présence dit que le texte s'achève dans ce segment.
- `extraTextFields` : autres champs de texte assemblés en parallèle (voir D7).
Ces règles sont vérifiées contre le schéma au chargement du profil. Un autre profil de texte suivi (articles, lettres) réutilise l'étape sans code.

### D4. Jointure entre deux pages
Par défaut une espace. Si la page précédente finit par un trait d'union de coupure et que la suivante reprend par une minuscule, le mot est recollé. La jointure garde la marque de changement de page (numéro de la page source) pour remonter à l'image.

### D5. Les ruptures sont montrées, pas masquées
La continuité entre deux pages se juge d'abord sur les deux indications : le dernier segment de la page N dit « continue » et le premier de la page N+1 dit « suite » → même bloc, sans incertitude ; les deux disent non → blocs distincts ; désaccord → bloc incertain, avec un motif qui nomme les deux pages. Un bloc dont le dernier segment dit « continue » sans page lue après lui est « inachevé », motif distinct de « page manquante ».
Quand l'indication manque (profil sans `continuesNextField`, page lue avant qu'elle existe), le repli est l'heuristique : une page dit « suite » alors que la précédente s'achevait par une fin nette (ponctuation finale, ou segment qui porte un champ de fin même sans point) ; une page ne dit pas « suite » alors que la précédente finissait au milieu d'une phrase. Restent : page précédente manquante ou en erreur, « suite » sans rien avant elle, « suite » avec un en-tête. L'écran liste ces blocs en premier.

### D6. Schéma du profil prikaz (version 1.1.0)
Une page rend une liste de segments :
`{ number, title, date, place, text, text_old, continues_previous, continues_next, signature }`
- `number` : numéro de l'ordre tel qu'écrit, vide pour une suite ou un texte hors ordre (avant-propos, page de titre) ;
- `date`, `place` : dans ce recueil, chaque ordre SE TERMINE le plus souvent par deux lignes, la date puis le lieu ; ils appartiennent au segment où ces lignes figurent sur la page, y compris une suite, et ne se remplissent que sur un segment terminé. La date est normalisée en JJ/MM/AAAA quand elle se lit en entier, le lieu donné sous sa forme usuelle en français ; les deux lignes RESTENT dans `text` ;
- `text` : le texte du segment sur cette page, en russe moderne, sans le rappel de la page précédente ;
- `text_old` : voir D7 ;
- `continues_previous`, `continues_next` : voir D1.
Le numéro de page imprimé et les titres courants ne font pas partie du texte.
Les pages lues avec la version 1.0.0 (sans `continues_next` ni `text_old`) restent lisibles, assemblables et relisibles : l'indication absente est inconnue et non fausse ; le formulaire propose la case décochée et l'enregistre ; `text_old` peut rester vide sur ces pages (le schéma l'admet, la consigne l'interdit au modèle), et le texte ancien du bloc est alors dit incomplet.

### D7. Lire en russe moderne et réécrire en orthographe ancienne, dans le même appel
Constat de l'utilisateur, éprouvé avec un modèle performant : les modèles lisent le russe d'avant la réforme mais rendent du russe moderne, et les moteurs d'OCR poussent dans le même sens. Exiger la lecture fidèle des lettres anciennes va contre leur pente. La voie fiable est en deux temps : le modèle lit et rend du russe moderne, puis réécrit ce texte en orthographe prérévolutionnaire, dont il applique bien les règles.
Les deux temps tiennent dans UN appel, page par page : chaque segment porte `text` puis `text_old`, dans cet ordre, pour que le modèle écrive d'abord le texte lu puis sa réécriture mot pour mot (mêmes mots, même ordre, même ponctuation, mêmes paragraphes ; un mot coupé en fin de page reste coupé au même endroit). Les règles de la réécriture sont dans la consigne du profil.
Premier choix, abandonné : une transformation du bloc assemblé (second appel, texte seul). Deux défauts à l'usage : (a) la réécriture ne se vérifiait pas face à l'image de la page, puisque l'écran des blocs ne montre pas les pages ; (b) elle doublait les appels. Dans le même appel, `text_old` se relit dans le formulaire de relecture, à côté de l'image, et se corrige comme tout autre champ.
L'assemblage joint `text_old` en parallèle de `text` (`extraTextFields`), avec la même jointure et le même recollage des mots coupés. Ce second texte est une reconstruction, toujours marquée comme telle : l'image reste la référence. Si une partie du bloc ne l'a pas, il est dit incomplet et le trou est marqué, jamais passé sous silence. Le rappel de fin de page précédente continue de porter sur `text`.
Le mécanisme générique des transformations de blocs reste (modernisation, traduction, résumé pour d'autres profils). Une transformation qu'un profil ne déclare plus garde ses résultats consultables, marqués comme d'une ancienne version ; elle ne se relance pas.

## Risks / Trade-offs

- [Un « suite » faux soude deux ordres] → signalement D5 ; correction d'une case à la relecture.
- [La réécriture en orthographe ancienne peut différer de la page (une graphie propre à l'imprimeur, une coquille d'époque)] → texte marqué comme reconstruit, image accessible depuis chaque passage.
- [Un ordre absent du recueil ou hors séquence] → aucun bloc inventé ; les numéros manquants sont listés.

## Open Questions

- Les champs de D6 conviennent-ils pour les articles à publier ?
