## ADDED Requirements

### Requirement: Origine des clés
Une clé d'API SHALL venir des clés enregistrées ou, à défaut, d'une variable d'environnement dédiée à vision (`VISION_GEMINI_API_KEY`, `VISION_OPENAI_API_KEY`, `VISION_MISTRAL_API_KEY`) ; la clé enregistrée prime. Les variables génériques des fournisseurs (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`) SHALL NOT être lues.

#### Scenario: Les deux existent
- **WHEN** une clé est enregistrée et une autre définie dans la variable dédiée
- **THEN** la clé enregistrée est utilisée, et l'état signale que la variable est aussi définie

#### Scenario: Seule la variable dédiée existe
- **WHEN** aucune clé n'est enregistrée et la variable dédiée est définie
- **THEN** la clé de la variable dédiée est utilisée

#### Scenario: Seule une variable générique existe
- **WHEN** seule une variable générique du fournisseur est définie
- **THEN** le fournisseur est sans clé, aucune requête ne part, et le message nomme la variable dédiée ou l'écran Réglages sans révéler la variable générique

#### Scenario: Clé enregistrée illisible
- **WHEN** la clé enregistrée ne peut plus être déchiffrée et la variable dédiée est définie
- **THEN** le fournisseur est signalé « clé enregistrée illisible » et la variable dédiée n'est pas utilisée tant que la clé n'est ni remplacée ni supprimée
