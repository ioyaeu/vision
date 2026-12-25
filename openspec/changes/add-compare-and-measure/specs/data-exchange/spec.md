## ADDED Requirements

### Requirement: Import de pages relues
Le système SHALL importer un JSONL de pages relues comme des pages portant une relecture, sans doublon.

#### Scenario: Page déjà importée
- **WHEN** une image déjà présente est importée de nouveau
- **THEN** aucune page n'est créée en double

### Requirement: Export des relectures
Le système SHALL exporter les relectures en JSONL et en CSV, à la demande.

#### Scenario: Export filtré
- **WHEN** un export est demandé pour un document
- **THEN** il ne contient que les relectures de ce document

### Requirement: Sauvegarde
Le système SHALL produire une archive complète de ses données et pouvoir la restaurer sur un dossier vide.

#### Scenario: Restauration
- **WHEN** une archive est restaurée
- **THEN** les documents, images, relectures et profils sont retrouvés
