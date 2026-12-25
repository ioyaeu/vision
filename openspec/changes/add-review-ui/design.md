## Context

L'API locale expose déjà les travaux, les extractions, les relectures et leur différence. Les profils portent un schéma JSON. Le service écoute sur la boucle locale et refuse toute origine de navigateur non listée. L'objectif final est un site privé sur NAS, derrière un proxy HTTPS, avec des comptes.

Le style suit le langage visuel d'Apple (clarté, retenue, profondeur) : c'est un outil de travail, pas une page de présentation. Le contenu prime, l'habillage s'efface.

## Goals / Non-Goals

Goals : relire une page vite et sans erreur, au clavier ; voir d'un coup d'œil où en est la file ; soumettre un document sans ligne de commande ; fonctionner pour tout profil.
Non-Goals : comptes, téléphone pour la relecture, édition de l'image, statistiques.

## Decisions

### D1. Fichiers statiques sans compilation
HTML, CSS et modules JavaScript natifs dans `web/`, servis par le service. Cohérent avec le noyau (Node sans étape de compilation) et avec une image Docker minimale.
Alternatives écartées : React ou Vue avec un outil de build (chaîne et dépendances pour trois écrans) ; rendu côté serveur (l'écran de relecture est très interactif).

### D2. Une seule page, routes par fragment
`/` sert l'interface ; les écrans sont `#/travaux`, `#/travaux/<id>`, `#/soumettre`. Les chemins de l'API ne changent pas et ne peuvent pas entrer en conflit avec ceux des écrans. Les fichiers sont sous `/assets/`.
Alternative écartée : préfixer l'API par `/api`, qui casserait la ligne de commande et les essais existants.

### D3. Formulaire tiré du schéma du profil
Chaque propriété du schéma donne un champ : liste fermée (`enum`) → menu, texte ou `null` → champ texte, `comments` et textes longs → zone de texte. L'ordre est celui du schéma. Un schéma à racine tableau donne une fiche par personne. Les libellés viennent d'un fichier facultatif `labels.json` du profil ; à défaut, le nom du champ.
Alternative écartée : un formulaire OFPRA écrit à la main, qu'il faudrait refaire pour WordPress et Geneanet.

### D4. Écran de relecture en deux volets
À gauche l'image, à droite les champs ; les deux défilent séparément. L'image garde 55 à 60 % de la largeur. En dessous de 1024 px, les volets s'empilent, image en haut et repliable.
- Image : ajuster à la largeur, zoom à la molette et au pincement, déplacement au glisser, rotation par quarts de tour. Aucun réglage n'est enregistré.
- Champs : pré-remplis avec la proposition du modèle. Un champ modifié porte une marque et un bouton « rétablir » ; la proposition d'origine reste lisible dessous. Un champ rempli par le modèle et vidé par le relecteur est marqué de la même façon.
- Plusieurs personnes : une fiche par personne, empilées, avec « ajouter » et « retirer ».
- Une relecture déjà enregistrée : l'écran part de la dernière relecture et affiche la différence avec la proposition.
- La réponse brute et, en double passe, la transcription sont dans un volet replié.
- « Enregistrer » enregistre la relecture et reste sur la page ; « Enregistrer et continuer » passe ensuite à la page suivante à relire du même document, puis au travail terminé suivant.

Clavier : Tab entre les champs, Cmd/Ctrl+Entrée ou Cmd/Ctrl+S enregistre et reste sur la page, Maj+Cmd/Ctrl+Entrée enregistre et passe à la suite, Alt+flèches change de page, `+` et `-` règlent le zoom quand aucun champ n'a le focus.
Alternative écartée : l'image en fenêtre flottante, qui masque toujours quelque chose.

### D5. File des travaux
Une liste groupée par document, la plus récente en haut. Un sélecteur segmenté filtre par état (tous, à relire, en cours, en erreur). Chaque ligne : nom de la page, profil, modèle, état, durée ; « relancer » sur une erreur, « annuler » sur un travail en attente ou en cours. Un travail en erreur affiche son message. La liste se rafraîchit toutes les 5 s tant qu'un travail est en attente ou en cours, et s'arrête quand l'onglet est caché. Chargement par pages de 100.
« À relire » : terminé sans relecture. Cet état est calculé par l'interface à partir du résumé, auquel l'API ajoute le nombre de relectures.

### D6. Soumission d'un dossier
Choix d'un dossier ou glisser-déposer (PNG, JPEG, WebP), dans l'ordre naturel des noms. Les vignettes sont créées à l'approche de la zone visible, jamais toutes à la fois. L'envoi se fait par lots : le document est créé avec le premier lot, les suivants s'y ajoutent (`POST /documents/:id/pages`) ; le traitement commence dès le premier lot. Une coupure reprend au lot manquant.
Chaque vignette porte une case à cocher : tout sélectionner, tout désélectionner, inverser, plage par Maj+clic. Les pages déjà traitées sont décochées par défaut.
Le fournisseur et le modèle se choisissent avec les éléments de `add-provider-settings` ; en son absence, un champ libre pré-rempli. L'avertissement « les images seront transmises à … » apparaît une fois, au moment où l'on bascule d'un fournisseur local vers un distant, pas à chaque envoi.
Alternative écartée : désigner un dossier du serveur. Utile sur NAS, mais c'est une lecture de fichiers pilotée à distance : elle attend les comptes.

### D10. Identité d'un document
Chaque image est déjà identifiée par son empreinte (SHA-256). L'interface calcule l'empreinte avant l'envoi et demande à l'API ce qu'elle connaît : une page déjà traitée est signalée avec son état (extraite, relue, date, profil, modèle) et l'utilisateur choisit d'ouvrir l'existant ou de retraiter. Un document garde un nom (par défaut celui du dossier) et une référence libre (cote). Rouvrir un dossier déjà soumis retrouve son document.
Alternative écartée : reconnaître par nom de fichier, qui change d'un export à l'autre.

### D11. Avancement et recherche
L'en-tête de la file montre le travail en cours, son modèle et sa durée écoulée, ainsi que le nombre de travaux restants et une estimation tirée des durées passées du même modèle. La file peut être mise en pause et reprise. Une recherche filtre par nom de document, référence, nom de page et état. Le service écrit une ligne de journal au début et à la fin de chaque travail, sans donnée des documents.

### D7. Jetons de style
Variables CSS reprises du système Apple : fonds `#FFFFFF` / `#F5F5F7` / `#FBFBFD` (sombre : `#000000` / `#1C1C1E` / `#2C2C2E`), texte `#1D1D1F` (sombre `#F5F5F7`), accent `#0071E3` (sombre `#2997FF`), grille de 8 px, rayons de 8 et 12 px, police système. Thème selon le réglage du système, avec un choix manuel mémorisé dans le navigateur.
Écarts assumés, parce que c'est un outil et non une vitrine :
- corps à 15 px dans le formulaire (17 px ailleurs), pour tenir seize champs sans défilement excessif ;
- texte secondaire `#6E6E73` en clair au lieu de `#86868B`, dont le contraste (3,6 pour 1) est insuffisant en petit corps ;
- trois couleurs d'état en plus de l'accent (vert `#34C759`, orange `#FF9F0A`, rouge `#FF3B30`), toujours doublées d'un libellé ;
- aucune animation de défilement ; transitions de 150 à 300 ms, coupées si le système demande moins de mouvement.
Toute carte cumule un cran de fond, une bordure d'un pixel et une ombre légère. Les cibles cliquables font au moins 44 px, et 32 px dans les lignes denses de la file sur ordinateur.

### D8. Sécurité de la page
En-tête `Content-Security-Policy` : `default-src 'self'`, images `'self' blob:`, aucun script ni style en ligne. Toute valeur extraite est insérée comme texte, jamais comme HTML. L'image d'une page est servie avec son type réel, `nosniff` et `Cache-Control: private`.
Le service accepte l'en-tête `Origin` égal à sa propre adresse d'écoute : le navigateur l'envoie pour les écritures de l'interface.

### D9. Tests
La logique sans affichage (formulaire tiré du schéma, marques de modification, état « à relire », ordre de la suite) est en modules purs testés avec `node:test`. Les routes sont testées sur le serveur. L'affichage est vérifié à la main selon une liste de contrôle, dans les deux thèmes.
Alternative écartée pour l'instant : des tests de navigateur automatisés, à ajouter avec les comptes.

### D12. Localisation français et anglais
Tous les textes de l'interface passent par un catalogue de messages (`web/locales/fr.json`, `en.json`) ; aucun texte n'est écrit dans le code des écrans. La langue suit celle du navigateur, avec un choix manuel mémorisé ; le français est la langue de repli. Dates, nombres et durées sont formatés par `Intl`. Les libellés de champs d'un profil sont eux aussi par langue. Les messages d'erreur de l'API portent un code stable : l'interface les traduit à partir du code, le texte français de l'API restant le repli. Un test vérifie que les deux catalogues ont les mêmes clés.
Les données extraites ne sont jamais traduites.
Alternative écartée : une bibliothèque d'internationalisation, inutile pour deux langues sans pluriels complexes.

## Risks / Trade-offs

- [Pas de comptes : toute personne du poste peut relire] → inchangé par rapport à l'API ; l'ouverture au réseau attend le changement des comptes.
- [Le champ modèle est libre : une faute de frappe échoue à l'exécution] → l'erreur du travail nomme le modèle ; une liste viendra avec une route dédiée.
- [Sans tests de navigateur, une régression d'affichage peut passer] → logique isolée et testée, liste de contrôle manuelle.

## Open Questions

- Les libellés français des champs OFPRA : repris de l'extension ou réécrits ?
