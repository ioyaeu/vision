## ADDED Requirements

### Requirement: Rotation mémorisée
Le système SHALL enregistrer la rotation d'une page et l'appliquer à l'affichage comme à l'envoi au modèle.

#### Scenario: Page rouverte
- **WHEN** une page tournée est rouverte
- **THEN** elle s'affiche dans l'orientation enregistrée

### Requirement: Recadrage
Le système SHALL proposer un recadrage aux bords détectés de la page, modifiable et refusable, et envoyer au modèle l'image recadrée.

#### Scenario: Avant la soumission
- **WHEN** un cadre est défini sur une page avant l'envoi du dossier
- **THEN** la première lecture par le modèle utilise déjà l'image recadrée

#### Scenario: Proposition ajustée
- **WHEN** l'utilisateur ajuste le cadre proposé et valide
- **THEN** les lectures suivantes de cette page utilisent ce cadre

#### Scenario: Capture d'écran d'une visionneuse
- **WHEN** l'image est une capture où la page est entourée d'une interface et d'un fond de numérisation
- **THEN** le cadre proposé entoure la page seule, sans l'interface ni le début de la page suivante

#### Scenario: Même cadre pour un document
- **WHEN** l'utilisateur applique le cadre d'une page à tout le document
- **THEN** toutes ses pages utilisent ce cadre, chacune restant modifiable

#### Scenario: Détection peu sûre
- **WHEN** les bords ne sont pas détectés avec assurance
- **THEN** la page entière est conservée

### Requirement: Original conservé
L'image d'origine MUST rester intacte et consultable, et l'identité d'une page MUST rester celle de son image d'origine.

#### Scenario: Retour à l'original
- **WHEN** la préparation d'une page est annulée
- **THEN** l'image d'origine est de nouveau utilisée

### Requirement: Préparation tracée
Chaque extraction SHALL indiquer la rotation et le cadre avec lesquels elle a été faite.

#### Scenario: Cadre modifié après coup
- **WHEN** le cadre change après une extraction
- **THEN** l'extraction reste marquée avec l'ancien cadre et rien n'est relancé sans demande
