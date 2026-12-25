# extraction-profiles

## ADDED Requirements

### Requirement: Déclaration d'un profil
Le système SHALL charger chaque profil depuis un dossier contenant un schéma de sortie, une consigne et des réglages, sans qu'aucun code ne soit ajouté.

#### Scenario: Profil valide
- **WHEN** un dossier de profil contient un schéma JSON valide, une consigne et un identifiant versionné
- **THEN** le profil apparaît dans la liste des profils avec son identifiant et sa version

#### Scenario: Schéma invalide
- **WHEN** le schéma d'un profil n'est pas un JSON Schema valide
- **THEN** le service refuse de démarrer et nomme le profil et l'erreur

### Requirement: Schéma unique
Le schéma du profil MUST être la définition des champs qui fait foi : il sert à la sortie structurée demandée au fournisseur, à la validation de la réponse et à la validation d'une relecture. La consigne, rédigée à la main, peut rappeler les champs (celle d'`ofpra-person`, reprise de l'extension, le fait).

#### Scenario: Champ inconnu dans une relecture
- **WHEN** une relecture contient un champ absent du schéma
- **THEN** elle est refusée avec le nom du champ

### Requirement: Profil OFPRA
Le système SHALL fournir un profil `ofpra-person` dont la sortie est une liste de personnes à 16 champs, identiques à ceux de l'extension, avec des valeurs fermées pour le sexe et la situation familiale.

#### Scenario: Valeur hors liste
- **WHEN** une réponse donne `Femme` pour le sexe
- **THEN** la validation échoue sur ce champ

### Requirement: Version du profil conservée
Chaque extraction MUST enregistrer l'identifiant et la version du profil utilisé.

#### Scenario: Profil modifié après coup
- **WHEN** un profil change de version
- **THEN** les extractions antérieures restent lisibles avec la version qui les a produites
