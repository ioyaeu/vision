## ADDED Requirements

### Requirement: Blocs assemblés
Le système SHALL réunir en un bloc les segments de pages successives d'un même document quand un segment est déclaré comme la suite de la page précédente.

#### Scenario: Texte sur deux pages
- **WHEN** le premier segment d'une page est déclaré « suite » et que la page précédente s'achève par un segment
- **THEN** les deux segments forment un seul bloc, dans l'ordre des pages

#### Scenario: Texte sur trois pages
- **WHEN** une page entière est la suite de la précédente et se poursuit sur la suivante
- **THEN** les trois segments forment un seul bloc

#### Scenario: Nouvel en-tête
- **WHEN** un segment porte son propre en-tête
- **THEN** il ouvre un nouveau bloc

### Requirement: Identifiant attribué par le service
L'identifiant d'un bloc MUST être calculé par le service à partir de l'ordre des pages et des indications « suite », et non recopié d'une réponse de modèle.

#### Scenario: Identifiant stable
- **WHEN** l'assemblage d'un document est demandé deux fois sans modification
- **THEN** les blocs et leurs identifiants sont les mêmes

### Requirement: Relecture prise en compte
L'assemblage SHALL utiliser la relecture d'une page quand elle existe, et refléter toute correction sans autre action.

#### Scenario: Correction d'une page
- **WHEN** le texte d'un segment est corrigé à la relecture
- **THEN** le bloc assemblé contient le texte corrigé

### Requirement: Jointure entre pages
Le système SHALL joindre les segments en recollant un mot coupé par un trait d'union en fin de page, et conserver la provenance de chaque partie.

#### Scenario: Mot coupé
- **WHEN** une page finit par un mot coupé et que la suivante reprend sa fin
- **THEN** le bloc contient le mot entier

#### Scenario: Retour à l'image
- **WHEN** un passage d'un bloc est consulté
- **THEN** la page dont il vient est identifiable

### Requirement: Ruptures signalées
Le système SHALL marquer un bloc comme incertain quand la continuité entre deux pages n'est pas établie.

#### Scenario: Page manquante
- **WHEN** une page du document est en erreur ou absente au milieu d'un bloc
- **THEN** le bloc est marqué incertain, avec la page en cause

#### Scenario: Indication contradictoire
- **WHEN** une page se dit « suite » alors que la précédente s'achevait sur une fin nette, ou l'inverse
- **THEN** le bloc est marqué incertain

### Requirement: Règles déclarées par le profil
L'assemblage MUST être piloté par les règles du profil, sans champ propre à un profil dans le code.

#### Scenario: Profil sans assemblage
- **WHEN** un profil ne déclare aucune règle d'assemblage
- **THEN** ses documents ne proposent pas de blocs assemblés

### Requirement: Transformation d'un bloc
Un profil SHALL pouvoir déclarer une transformation du texte assemblé par un modèle, dont le résultat est conservé à côté du texte lu et marqué comme produit par transformation.

#### Scenario: Réécriture en orthographe ancienne
- **WHEN** le profil déclare une réécriture et qu'un bloc est assemblé
- **THEN** le bloc présente le texte lu et le texte réécrit, le second étant signalé comme reconstruit

#### Scenario: Bloc corrigé
- **WHEN** le texte lu d'un bloc change après une relecture
- **THEN** sa transformation est signalée comme périmée jusqu'à ce qu'elle soit refaite
