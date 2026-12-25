## ADDED Requirements

### Requirement: Origine des clés
Une clé d'API SHALL venir de l'environnement ou, à défaut, des clés enregistrées ; l'environnement prime.

#### Scenario: Les deux existent
- **WHEN** une clé est définie dans l'environnement et une autre enregistrée
- **THEN** celle de l'environnement est utilisée
