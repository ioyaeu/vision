## 1. Essais préalables sur le site (brouillons, à la main)

- [x] 1.1 Créer un brouillon par l'API avec le compte dédié, le comparer à un ordre saisi à la main, le supprimer
- [x] 1.2 Essayer la route de liaison du module de langues sur des brouillons ; consigner son comportement

## 2. Destination

- [x] 2.1 Tests en échec puis code : destination, jeton chiffré, test de connexion, refus sans HTTPS
- [x] 2.2 Écran des réglages : destination, test

## 3. Gabarit et rendu

- [x] 3.1 Tests en échec puis code : gabarit par langue, échappement, date, rubriques
- [x] 3.2 Profil prikaz : titre en orthographe ancienne, traductions française et anglaise, gabarit

## 4. Publication

- [x] 4.1 Tests en échec sur faux site : brouillon, mise à jour, article déjà en ligne, article modifié sur le site
- [x] 4.2 Liaison des langues selon le résultat de 1.2
- [x] 4.3 Écran du document à onglets (Pages, Blocs, Publication) selon le profil ; tableau par bloc et par langue ; publier, rattacher, lien vers l'article ; compteur dans la file

- [x] 4.4 Glossaire du profil joint aux traductions (fichier `glossary.json`, termes présents dans le texte, péremption) ; glossaire de départ de `prikaz`
- [x] 4.5 Écran des blocs : transformation retirée sans colonne (volet replié, suppression d'un résultat), pages manquantes relançables ; cadre appliqué une page sur deux

- [x] 4.6 Constats des revues (sécurité, fichier par fichier) : identifiant de la liaison vérifié sur le site visé, statut relu et confirmation `online`, jeton lié à l'origine et au compte, adresses neutralisées, numéro du champ et forme du titre, reprise par intention, lien identifié par sa clé ; faux site fidèle à un réseau (identifiants par site, article programmé, auto-intégration)

- [x] 4.7 Une traduction par langue, titre et texte ensemble : sorties nommées d'une transformation (un appel, réponse JSON validée, réponse brute gardée en cas de refus), gabarit qui cite les sorties, profil `prikaz` 1.3.0, base en version 11, anciens résultats lisibles
- [x] 4.8 Écran des blocs : trois colonnes (texte lu, une carte par langue), texte ancien en volet replié, un bouton par carte, traduction par bloc et par lot, consentement à la transmission une fois par écran et par fournisseur (blocs et Publication)
- [x] 4.9 Destinations : détection des sites (XML-RPC, langue de la page d'accueil, rubriques), formulaire sans texte d'exemple ni saisie perdue, message exact du service à côté du champ, test grisé sur un état non enregistré, adresse verrouillée tant que des articles y sont rattachés

## 5. Vérification

- [ ] 5.1 `npm test`, typecheck, `openspec validate --strict`, revue de sécurité et revue fichier par fichier avant fusion
- [ ] 5.2 Publier un ordre réel en brouillon dans les trois langues ; consigner le résultat
