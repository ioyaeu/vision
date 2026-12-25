## ADDED Requirements

### Requirement: Deux sources de profils
Le système SHALL charger les profils du dépôt, en lecture seule, et ceux enregistrés dans les données ; un changement enregistré s'applique sans redémarrage.

#### Scenario: Profil du dépôt
- **WHEN** on tente de modifier un profil du dépôt
- **THEN** la modification est refusée et la duplication proposée
