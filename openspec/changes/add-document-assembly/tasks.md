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
