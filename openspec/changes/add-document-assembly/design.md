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

## Risks / Trade-offs

- [Un « suite » faux soude deux ordres] → signalement D5 ; correction d'une case à la relecture.
- [Orthographe russe d'avant la réforme : lecteurs non mesurés sur ce texte] → mesure préalable sur quelques pages relues à la main.
- [Un ordre absent du recueil ou hors séquence] → aucun bloc inventé ; les numéros manquants sont listés.

## Open Questions

- Les champs de D6 conviennent-ils pour les articles à publier ?
- Garde-t-on l'orthographe d'origine dans le bloc assemblé, avec une version modernisée à côté ?
