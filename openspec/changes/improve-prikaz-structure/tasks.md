## 1. Assemblage

- [x] 1.1 Tests en échec : segments sans en-tête rattachés jusqu'à un champ de fin, l'un des champs suffit, bloc clos, en-tête prématuré signalé, page manquante signalée, identité des blocs, textes supplémentaires
- [x] 1.2 Règle `openUntilClosed` dans `assemble`, motif `heading_before_end`, libellés et export
- [x] 1.3 Tests en échec puis code : `markup`, jointure d'un titre ou d'une citation en tête de page
- [x] 1.4 Validation du profil : la règle demande un champ de fin ; `markup` vaut « markdown »

## 2. Profil prikaz 1.4.0

- [x] 2.1 Tests en échec : version, règles, consigne (un segment par ordre, Markdown, échappement, signature), exemple, consignes de traduction
- [x] 2.2 `profile.json`, `prompt.md`, `translate-fr.md`, `translate-en.md`, libellés
- [ ] 2.3 Relancer quelques pages d'un ordre long avec la version 1.4.0 et relire le résultat (à la main de l'utilisateur : chaque relance a un coût)

## 3. Publication

- [x] 3.1 Tests en échec : conversion du sous-ensemble, injections, Markdown mal formé, lignes très longues, texte sans marque inchangé
- [x] 3.2 Analyseur partagé, conversion en HTML, échappement déplacé sans changement
- [x] 3.3 Tests en échec puis code : partie repliée du gabarit (rendu, validation, titres cités, transformations citées)
- [x] 3.4 Gabarit de `prikaz` : langue du site seule en français et en anglais ; russe moderne puis orthographe d'origine repliée
- [ ] 3.5 Vérifier sur un brouillon réel que le site garde `<details>` pour un compte Éditeur

## 4. Interface

- [x] 4.1 Jeu de cas partagé joué contre l'arbre, le HTML du service et les nœuds de la page
- [x] 4.2 Affichage mis en forme : texte lu d'un bloc avec ses repères de page, textes supplémentaires, traductions, aperçu de publication
- [x] 4.3 Tests en échec puis code : bascule « Aperçu / Modifier » (logique pure, puis écran de relecture sur le faux document)
- [x] 4.4 Styles (clair et sombre par les jetons), libellés français et anglais
- [ ] 4.5 Vérifier dans un navigateur : rendu, focus, lecteur d'écran (non fait : seules les fonctions pures et le faux document sont testés)

## 6. Signature (profil prikaz 1.5.0)

- [x] 6.1 Tests en échec : `signature_old` (schéma, consigne, exemple, libellés, formulaire), page d'avant 1.5.0, signature gardée avec le bloc, signatures contradictoires
- [x] 6.2 Schéma, consigne, libellés, `extraKeyFields`
- [x] 6.3 Tests en échec puis code : sortie `signature` des traductions, demandée seulement pour un ordre signé ; traduction d'avant périmée ; consignes de traduction
- [x] 6.4 Tests en échec puis code : partie `line` du gabarit (rendu, alignement par classe fixe, omission, blocage, validation) ; gabarit de `prikaz`
- [x] 6.5 Tests en échec puis code : règle `endFields`, ligne de fin dans l'onglet des ordres, les cartes de traduction et l'aperçu de publication
- [ ] 6.6 Vérifier sur un brouillon réel que le thème rend la classe d'alignement

## 7. Correction manuelle d'une traduction

- [x] 7.1 Tests en échec puis code : validation partagée (`checkOutputs`, `checkCorrection`), colonnes de la version 12 et migration depuis la version 11
- [x] 7.2 Tests en échec puis code : enregistrement et retrait dans la base, lecture à la place du résultat du modèle (blocs, exports, article et son empreinte), péremption et réenregistrement, identité de bloc
- [x] 7.3 Tests en échec puis code : relance refusée sans `replaceManual`, correction remplacée par le nouveau résultat seulement, relance de lot qui saute et nomme
- [x] 7.4 Tests en échec puis code : routes `PUT` et `DELETE …/correction`, refus (forme, champ désigné, 409, taille, origine)
- [x] 7.5 Tests en échec puis code : champs et brouillons (logique pure), puis l'onglet des blocs sur le faux document (bascule, enregistrement, refus, retour au modèle, relances, quitter l'onglet)
- [x] 7.6 Styles, libellés français et anglais, README
- [ ] 7.7 Vérifier dans un navigateur : saisie longue, curseur gardé pendant un rafraîchissement, focus, lecteur d'écran (non fait : seules les fonctions pures et le faux document sont testés)

## 5. Vérification

- [x] 5.0 Corrections après relecture du lot, tests en échec d'abord : intertitre replié omis quand aucun modèle ne s'applique ; champ de fin sans effet sur un segment qui annonce une suite
- [x] 5.1 `npm test`, `npm run typecheck`
- [x] 5.2 `openspec validate improve-prikaz-structure`

## 8. Corrections après revue

- [x] 8.1 Tests en échec puis code : mot coupé recollé dans une citation poursuivie et sous une emphase fermée (`joinTexts`, textes supplémentaires, identité du bloc)
- [x] 8.2 Tests en échec puis code : appel de note « *) » et astérisques dans un mot ou un nombre laissés en texte (jeu de cas partagé)
- [x] 8.3 Tests en échec puis code : motif `attached_without_continuation` (rattachement sans annonce de suite, ordre jamais clos en fin de document), libellés et export ; « ni date, ni lieu, ni signature »
- [x] 8.4 Tests en échec puis code : saisie en cours protégée des relances (`except` / `held`), « Revenir au modèle » désactivé pendant la saisie, saisie abandonnée dite
- [x] 8.6 Tests en échec puis code, revue des tableaux et des annexes : tableaux successifs séparés, signalement `title_before_end`, graphie la plus proche dans le glossaire et recherche sans garder les passages, rubrique désignée par son slug déclaré
- [x] 8.7 Tests en échec puis code : vers (lignes « : »), retrait publié et affiché, jointure des pages, consignes de lecture et de traduction
- [ ] 8.5 Vérifier dans un navigateur les points 8.2 à 8.4 (non fait : fonctions pures et faux document seulement)
