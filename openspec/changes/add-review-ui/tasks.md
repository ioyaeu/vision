## 1. API

- [x] 1.1 Tests en échec : image d'une page, origine propre, résumé enrichi (relectures, profil, modèle)
- [x] 1.2 Implémenter ces trois points ; `npm test` passe
- [x] 1.3 Tests en échec : `/`, `/assets/`, politique de sécurité, sortie du dossier refusée
- [x] 1.4 Servir l'interface ; `npm test` passe

- [x] 1.5 Tests en échec puis code : ajout de pages par lots sans doublon, reconnaissance par empreinte, nom et référence d'un document
- [x] 1.6 Tests en échec puis code : pause et reprise, travail en cours, journal de début et de fin de travail

## 2. Logique de l'interface (modules purs)

- [x] 2.1 Tests en échec : formulaire tiré d'un schéma (liste fermée, texte, racine tableau, libellés)
- [x] 2.2 Implémenter la construction du formulaire
- [x] 2.3 Tests en échec : marques de modification, rétablissement, valeur vidée
- [x] 2.4 Implémenter l'état du formulaire
- [x] 2.5 Tests en échec : état « à relire », page suivante à relire
- [x] 2.6 Implémenter ces règles
- [x] 2.7 Tests en échec puis code : catalogue de messages, repli sur le français, mêmes clés dans les deux langues

## 3. Écrans

- [x] 3.1 Jetons de style, thèmes clair et sombre, barre de navigation
- [x] 3.2 File des travaux : liste, filtre, rafraîchissement, relancer et annuler
- [x] 3.3 Relecture : visionneuse d'image (zoom, déplacement, rotation)
- [x] 3.4 Relecture : formulaire, personnes multiples, enregistrement, erreurs par champ, raccourcis
- [x] 3.5 Soumission : dossier, vignettes à la demande, envoi par lots et reprise, pages déjà traitées, avertissement à la bascule
- [x] 3.7 Avancement de la file, pause et reprise, recherche
- [x] 3.6 Libellés français et anglais du profil `ofpra-person`

## 4. Vérification

- [x] 4.1 `npm test`, `npm run typecheck`, `openspec validate add-review-ui --strict`
- [ ] 4.2 Liste de contrôle manuelle dans les deux thèmes : contraste, cartes visibles, clavier seul, largeur de 1024 px
- [ ] 4.3 Relire une page réelle de bout en bout sur le poste ; consigner le résultat sans valeurs
