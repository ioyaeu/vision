## 1. Assemblage

- [x] 1.1 Tests en échec : blocs sur deux et trois pages, nouvel en-tête, identifiants stables, relecture d'abord
- [x] 1.2 Implémenter l'assemblage (module pur) et les règles du profil
- [x] 1.3 Tests en échec puis code : jointure, mot coupé, provenance
- [x] 1.4 Tests en échec puis code : ruptures signalées

## 2. Profil prikaz

- [x] 2.1 Schéma, consigne (avec le rappel de fin de page) et libellés, après validation des champs
- [ ] 2.2 Relire à la main quelques pages pour servir de référence

- [x] 2.3 Tests en échec puis code : transformation d'un bloc (réécriture), résultat marqué, périmé après correction

## 3. API et interface

- [x] 3.1 Route des blocs d'un document, export en texte et en JSON
- [x] 3.2 Écran des blocs : incertains d'abord, retour à la page source

## 4. Vérification

- [x] 4.1 `npm test`, typecheck, `openspec validate --strict`
- [x] 4.4 Fusion avec les essais multiples : assemblage sur l'essai retenu, essais avant transformations dans la file, transformations en version 7 du schéma, tests de migration (version 4, 5 et « 6 transformations seules »)
- [ ] 4.2 Mesurer la lecture (en russe moderne) puis la réécriture en orthographe ancienne sur les pages de référence
- [ ] 4.3 Assembler une suite réelle de pages et compter les blocs incertains

## 5. Corrections après revue et usage réel (profil 1.1.0)

- [x] 5.1 Identifiant de bloc fondé sur le travail de la page ; résultat de transformation rattaché à l'identité du segment d'ouverture ; migration des lignes positionnelles (version 8 du schéma)
- [x] 5.2 `headingFields`, `closingFields` : une suite qui porte date et lieu reste une suite ; clé du bloc prise parmi toutes ses parties ; valeurs contradictoires signalées
- [x] 5.3 `continuesNextField` : continuité jugée sur les deux indications, désaccord et bloc inachevé signalés, heuristique en repli
- [x] 5.4 Profil `prikaz` 1.1.0 : date et lieu en fin d'ordre, `continues_next`, `text_old` dans le même appel ; pages lues en 1.0.0 toujours assemblables et relisibles
- [x] 5.5 `extraTextFields` : textes assemblés en parallèle, dits reconstruits, incomplets quand une partie manque
- [x] 5.6 Transformation retirée d'un profil : résultats consultables, non relançables ; cible d'une transformation annoncée
- [ ] 5.7 Relancer les huit pages déjà lues avec la version 1.1.0 et comparer `text_old` à l'ancienne transformation du bloc

