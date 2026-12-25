## Context

Constaté sur le site de destination, en lecture : un multisite WordPress de trois sites (français à la racine, russe, anglais), le module Multisite Language Switcher (routes REST `msls/v1/create-translation` et `untranslated-posts`), le thème Avada. Sur 87 articles, un seul contient un code du constructeur de pages ; les ordres existants sont du texte en paragraphes, une ligne horizontale et un intertitre. Leur date de publication est la date de l'ordre. Les mots de passe d'application sont activés. Les rubriques d'ordres n'existent que sur le site russe.

## Goals / Non-Goals

Goals : publier un ordre dans les trois langues sans ressaisie, sans doublon, en gardant la main sur la mise en ligne.
Non-Goals : piloter le thème, reproduire une mise en page du constructeur.

## Decisions

### D1. API REST et mot de passe d'application
Appels à l'API standard de WordPress, authentifiés par un mot de passe d'application d'un compte dédié au rôle Éditeur sur chaque site. Le jeton est saisi dans les réglages, chiffré dans le coffre, jamais rendu ni journalisé. HTTPS exigé pour une destination.
Alternatives écartées : piloter l'interface d'administration (fragile) ; un compte administrateur (droits excessifs) ; XML-RPC (obsolète).

### D2. Contenu simple, sans code de thème
Le corps est du HTML élémentaire : paragraphes, `<hr />`, `<h2>`. Le thème habille à l'affichage. Tout texte venu d'un document est échappé avant d'être placé dans le HTML.
Alternative écartée : produire les codes du constructeur Avada, inutiles ici et liés à un thème.

### D3. Gabarit de publication dans le profil
`publish` dans `profile.json` décrit, pour chaque langue de destination : le titre, le corps (parties ordonnées : champ de texte, séparateur, intertitre), la date (champ du bloc, sinon date du jour) et les rubriques par leur nom. Aucun champ propre à `prikaz` dans le code.
Pour `prikaz` : titre russe en orthographe ancienne (« Приказъ № 86. », ou le titre ancien de l'ordre sans numéro), « Prikaz n° 86 » en français, « Prikaz No. 86 » en anglais ; rubrique « Prikazy » en français et en anglais ; date de l'ordre dans les trois langues.

### D4. Brouillon d'abord
Un article est créé avec le statut brouillon. La mise en ligne reste un geste de l'utilisateur, sur le site ou par un bouton distinct et confirmé. Rien n'est publié automatiquement.

### D5. Sans doublon
L'application garde, par bloc et par langue, l'identifiant de l'article distant et l'empreinte de ce qui a été envoyé. Republier met l'article à jour. Avant une première création, elle cherche sur le site un article de même numéro et de même date dans la rubrique : s'il existe, elle propose de le rattacher au lieu de créer. Un article modifié sur le site depuis le dernier envoi n'est pas écrasé sans confirmation.

### D6. Traductions sur l'ordre assemblé
Les versions française et anglaise sont des transformations du bloc (mécanisme existant) : un ordre entier, texte seul, un appel par langue. Elles sont relues dans l'écran des blocs avant publication ; une traduction périmée bloque la publication de sa langue.
Alternative écartée : traduire page par page, qui coupe les phrases aux sauts de page.

### D7. Liaison des langues
Après création des trois articles, leurs liens sont posés par le module de langues. Si sa route ne permet pas de relier des articles existants, la liaison est signalée « à faire à la main » plutôt que simulée. À vérifier par un essai en brouillon avant d'écrire le code.

### D8. Rubriques
Les rubriques nommées par le gabarit sont cherchées sur chaque site ; une rubrique absente est créée, après confirmation à la première publication.

## Risks / Trade-offs

- [Comportement réel de la route de liaison inconnu] → essai manuel sur un brouillon d'abord (D7).
- [Réglages du thème propres à un article non visibles par l'API] → comparer un brouillon créé par l'API à un article saisi à la main.
- [Jeton valable sur les trois sites avec les droits d'un Éditeur] → compte dédié, jeton révocable, brouillons seulement.
- [Dates de publication anciennes (années 1920)] → déjà pratiqué sur le site ; vérifier le tri et les archives du thème.

## Open Questions

- Faut-il publier aussi les textes sans numéro (avant-propos, lettres) ?
- La signature d'un ordre : dans le corps, comme aujourd'hui, ou dans un champ à part ?
