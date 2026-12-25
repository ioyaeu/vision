## Context

Le service transmet à chaque page les données de la précédente et les 300 derniers caractères de son texte, en préférant la relecture. Le recueil compte 277 pages ; chaque ordre porte un en-tête (« Приказъ № 7 »), souvent une date et un lieu, puis son texte.

## Goals / Non-Goals

Goals : un bloc de texte par ordre, fidèle, dans l'ordre du recueil ; savoir où un bloc est incertain.
Non-Goals : corriger le texte, deviner un ordre manquant.

## Decisions

### D1. Le modèle dit « suite », le service attribue l'identifiant
Chaque segment rendu par le modèle porte `continues_previous` (vrai seulement pour le premier segment d'une page, quand elle commence au milieu d'un ordre) et, s'il a un en-tête, son numéro tel qu'il est écrit. L'identifiant du bloc est attribué par le service : un segment « suite » prend celui du dernier segment de la page précédente ; un segment à en-tête ouvre un nouveau bloc.
Alternative écartée : demander au modèle de recopier l'identifiant de l'ordre précédent. Un petit modèle le recopie mal ou l'invente, et l'erreur se propage à toutes les pages suivantes. Un booléen est plus sûr, et le calcul reste vérifiable.

### D2. L'assemblage est une vue calculée
Les blocs sont recalculés à partir des pages (relecture si elle existe, sinon proposition) à chaque demande : corriger une page corrige le bloc, sans état à resynchroniser. Rien n'est stocké en double.
Avec les essais multiples (add-compare-and-measure), « la proposition » d'une page est celle de son **essai retenu**, et l'état de la page pour l'assemblage est celui de cet essai : en erreur ou annulé, la page manque, même si un autre essai a abouti ; une relance en attente, en cours ou en erreur à côté d'un essai retenu terminé ne change rien. Retenir un autre essai, ou supprimer l'essai retenu, change le texte du bloc à la demande suivante ; l'empreinte gardée avec chaque transformation suffit à la dire périmée, sans autre mécanisme. La provenance d'une partie reste le travail (la page), jamais l'essai.
Dans la file, les essais de pages passent toujours avant les transformations ; une transformation relit son bloc au moment où elle est prise.
Base : les essais multiples sont la version 6 du schéma, les transformations la version 7. Une base d'essai qui aurait reçu les transformations sous le numéro 6 sans la table des essais est convertie à l'ouverture (c'est l'absence de la table `attempts` qui déclenche la conversion), ses résultats gardés.
Alternative écartée : enregistrer les blocs, qui deviendraient faux à la première correction.

### D3. Règles déclarées par le profil
`profile.json` : `assembly: { textField, continuesField, keyFields, joiner }`. `keyFields` (numéro, date) donnent le titre du bloc. Un autre profil de texte suivi (articles, lettres) réutilise l'étape sans code.

### D4. Jointure entre deux pages
Par défaut une espace. Si la page précédente finit par un trait d'union de coupure et que la suivante reprend par une minuscule, le mot est recollé. La jointure garde la marque de changement de page (numéro de la page source) pour remonter à l'image.

### D5. Les ruptures sont montrées, pas masquées
Un bloc est marqué incertain quand : la page précédente manque ou est en erreur ; une page dit « suite » alors que la précédente s'achevait par une fin d'ordre nette ; une page ne dit pas « suite » alors que la précédente finissait au milieu d'une phrase. L'écran liste ces blocs en premier.

### D6. Schéma du profil prikaz (proposition à valider)
Une page rend une liste de segments :
`{ number, title, date, place, text, continues_previous, signature }`
- `number` : numéro de l'ordre tel qu'écrit, vide pour une suite ou un texte hors ordre (avant-propos, page de titre) ;
- `text` : le texte du segment sur cette page, sans le rappel de la page précédente ;
- `continues_previous` : voir D1.
Le numéro de page imprimé et les titres courants ne font pas partie du texte.

### D7. Lire en russe moderne, réécrire en orthographe ancienne
Constat de l'utilisateur, éprouvé avec un modèle performant : les modèles lisent le russe d'avant la réforme mais rendent du russe moderne, et les moteurs d'OCR poussent dans le même sens. Exiger la lecture fidèle des lettres anciennes va contre leur pente. La voie fiable est en deux temps : le modèle lit et rend du russe moderne ; une seconde étape lui fait réécrire ce texte en orthographe prérévolutionnaire, dont il applique bien les règles (environ 99 % de résultats valides sur les relectures de l'utilisateur).
Chaque bloc assemblé porte donc deux textes : le texte lu (moderne), issu du champ `text` des segments, et sa réécriture, conservée à côté du bloc et non dans le schéma des pages. La réécriture est une reconstruction, marquée comme telle : l'image reste la référence. La réécriture se fait sur le bloc assemblé plutôt que page par page, pour ne pas couper un mot ou une phrase.
C'est une étape de transformation déclarée par le profil (consigne, champ source, champ cible), réutilisable ailleurs : modernisation, traduction, résumé.
Alternative écartée : demander la transcription fidèle en une passe, que les modèles ne tiennent pas.

## Risks / Trade-offs

- [Un « suite » faux soude deux ordres] → signalement D5 ; correction d'une case à la relecture.
- [La réécriture en orthographe ancienne peut différer de la page (une graphie propre à l'imprimeur, une coquille d'époque)] → texte marqué comme reconstruit, image accessible depuis chaque passage.
- [Un ordre absent du recueil ou hors séquence] → aucun bloc inventé ; les numéros manquants sont listés.

## Open Questions

- Les champs de D6 conviennent-ils pour les articles à publier ?
