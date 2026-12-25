## 1. Stockage et traitement

- [ ] 1.1 Tests en échec : préparation enregistrée, original intact, image préparée en cache, extraction tracée
- [ ] 1.2 Implémenter avec `sharp`, chargé à la demande

## 2. Détection

- [ ] 2.1 Tests en échec sur images de synthèse : page sur fond, capture avec interface et page suivante, marge de sécurité, détection peu sûre
- [ ] 2.2 Implémenter la détection ; détecteur Apple Vision facultatif

## 3. Interface

- [ ] 3.1 Outil de cadre et de rotation à la soumission (cadre proposé, appliquer à tout le dossier, détecter pour chaque page) et à la relecture

## 4. Vérification

- [ ] 4.1 `npm test`, typecheck, `openspec validate --strict`
- [ ] 4.2 Mesurer durée et accord avec et sans recadrage sur des pages relues, sans valeurs
