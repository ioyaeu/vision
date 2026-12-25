## 1. Essais préalables sur le site (brouillons, à la main)

- [x] 1.1 Créer un brouillon par l'API avec le compte dédié, le comparer à un ordre saisi à la main, le supprimer
- [x] 1.2 Essayer la route de liaison du module de langues sur des brouillons ; consigner son comportement

## 2. Destination

- [ ] 2.1 Tests en échec puis code : destination, jeton chiffré, test de connexion, refus sans HTTPS
- [ ] 2.2 Écran des réglages : destination, test

## 3. Gabarit et rendu

- [ ] 3.1 Tests en échec puis code : gabarit par langue, échappement, date, rubriques
- [ ] 3.2 Profil prikaz : titre en orthographe ancienne, traductions française et anglaise, gabarit

## 4. Publication

- [ ] 4.1 Tests en échec sur faux site : brouillon, mise à jour, article déjà en ligne, article modifié sur le site
- [ ] 4.2 Liaison des langues selon le résultat de 1.2
- [ ] 4.3 Écran du document à onglets (Pages, Blocs, Publication) selon le profil ; tableau par bloc et par langue ; publier, rattacher, lien vers l'article ; compteur dans la file

## 5. Vérification

- [ ] 5.1 `npm test`, typecheck, `openspec validate --strict`, revue de sécurité et revue fichier par fichier avant fusion
- [ ] 5.2 Publier un ordre réel en brouillon dans les trois langues ; consigner le résultat
