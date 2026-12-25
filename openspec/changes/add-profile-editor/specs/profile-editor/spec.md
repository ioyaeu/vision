## ADDED Requirements

### Requirement: Édition d'un profil
L'interface SHALL permettre de créer, dupliquer et modifier un profil : ses champs, leurs libellés et ses réglages.

#### Scenario: Nouveau champ
- **WHEN** un champ à choix fermé est ajouté et le profil enregistré
- **THEN** les travaux suivants le demandent au modèle et le formulaire de relecture le présente

#### Scenario: Schéma invalide
- **WHEN** le profil ne peut pas produire un schéma valide
- **THEN** l'enregistrement est refusé en nommant le champ en cause

### Requirement: Versions immuables
Chaque enregistrement MUST créer une nouvelle version, et une version existante MUST NOT être modifiée.

#### Scenario: Relecture ancienne
- **WHEN** une extraction faite avec une ancienne version est rouverte
- **THEN** son formulaire est celui de cette version

### Requirement: Consignes par modèle
Un profil SHALL porter une consigne par défaut et des consignes propres à des modèles, visibles et modifiables.

#### Scenario: Consigne propre
- **WHEN** un modèle a sa propre consigne
- **THEN** elle est utilisée à la place de la consigne par défaut, et l'interface montre laquelle s'applique

### Requirement: Règles de mesure par champ
Un profil SHALL pouvoir déclarer, pour chaque champ, qu'une valeur proposée alors que la relecture est vide n'est pas comptée comme une erreur, ou que le champ est exclu des mesures.

#### Scenario: Champ volontairement non saisi
- **WHEN** un champ porte cette règle et que le modèle le remplit alors que la relecture le laisse vide
- **THEN** l'évaluation ne le compte ni comme juste ni comme ajouté à tort

#### Scenario: Champ demandé mais non transmis
- **WHEN** un champ est marqué comme non transmis
- **THEN** le modèle le remplit, l'interface le présente à part des champs à relire, et il n'entre ni dans les mesures ni dans ce qui est envoyé à la destination

#### Scenario: Autre profil
- **WHEN** un profil ne déclare aucune règle de mesure
- **THEN** tous ses champs sont évalués de la même façon

### Requirement: Archivage
Un profil SHALL pouvoir être archivé sans que ses travaux ni ses relectures disparaissent.

#### Scenario: Profil archivé
- **WHEN** un profil est archivé
- **THEN** il n'est plus proposé à la soumission et ses travaux restent consultables

### Requirement: Essai d'un brouillon
L'interface SHALL permettre d'essayer un profil en cours de modification sur une page, sans créer de version.

#### Scenario: Essai
- **WHEN** un brouillon est essayé sur une page
- **THEN** le résultat est affiché et aucune version ni relecture n'est créée
