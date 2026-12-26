## 1. Variantes et fusion (module pur)

- [x] 1.1 Tests en échec : graphie rencontrée citée, doublon entre entrées refusé, refus désigné par champ
- [x] 1.2 Tests en échec : fusion fichier + local (remplacement, désactivation, ajout), heurt après changement du fichier, essai de reconnaissance
- [x] 1.3 Implémenter variantes, validation par champ, fusion et essai dans `src/profiles/glossary.ts`

## 2. Glossaire local dans la base

- [x] 2.1 Tests en échec : écrire, désactiver, réactiver, supprimer, renommer ; refus précis ; borne du nombre d'entrées ; ligne invalide non lue
- [x] 2.2 Tests en échec : les traductions suivent le glossaire effectif ; conséquence annoncée sans rien écrire ni relancer
- [x] 2.3 Test en échec : migration depuis une base de version 12, idempotente
- [x] 2.4 Implémenter `src/store/glossary.ts`, la version 13 du schéma et le point de lecture unique dans `src/store/store.ts`

## 3. API

- [x] 3.1 Tests en échec : lecture, écriture, suppression, conséquence, essai, export ; contrôles d'hôte, d'origine, de Sec-Fetch-Site et de corps
- [x] 3.2 Implémenter les routes

## 4. Interface

- [x] 4.1 Tests en échec : logique de l'écran (recherche, gestes, formulaire, refus par champ), catalogues
- [x] 4.2 Tests en échec : écran monté sur un faux document (tableau, confirmation, refus, essai), liens depuis les réglages et les blocs
- [x] 4.3 Implémenter l'écran, les liens, les catalogues `fr` et `en`, les styles
- [ ] 4.4 Vérifier l'écran dans un navigateur, clair et sombre, au clavier

## 5. Profil prikaz

- [x] 5.1 Adapter les tests des décisions de l'utilisateur à la forme à variantes, sans en affaiblir une
- [x] 5.2 Fusionner les doublons de graphie de `profiles/prikaz/glossary.json` ; devise et réponse : « Toujours prêt », « Be Prepared »

## 6. Vérification

- [x] 6.1 `npm test`, `npm run typecheck`, `openspec validate add-glossary-editor`

## 7. Corrections après revue

- [x] 7.1 Tests en échec puis code : ajout refusé sur un terme existant, modification désignée (`replaces`), renommage vers un terme pris, entrée enregistrée active (`disabled` explicite)
- [x] 7.2 Tests en échec puis code : doublon signalé à l'écran avant l'envoi, confirmation refermée par une saisie, garde de sortie de l'écran
- [x] 7.3 Tests en échec puis code : bornes de coût (600 graphies, 8 mots, cache de 2000 motifs), séparateurs de ligne Unicode refusés
- [ ] 7.4 Vérifier l'écran dans un navigateur (non fait : fonctions pures et faux document seulement)
