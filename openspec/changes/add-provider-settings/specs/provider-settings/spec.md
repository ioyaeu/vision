## ADDED Requirements

### Requirement: Modèles disponibles
Le système SHALL lister, pour chaque fournisseur, les modèles utilisables, et les rafraîchir à la demande.

#### Scenario: Modèle installé depuis
- **WHEN** un modèle est installé dans Ollama puis la liste rafraîchie
- **THEN** il apparaît sans redémarrer le service

#### Scenario: Modèle relayé
- **WHEN** un modèle Ollama est relayé vers un service distant
- **THEN** il n'est pas proposé

### Requirement: Test de connexion
Le système SHALL vérifier la connexion à un fournisseur sans envoyer d'image et dire précisément ce qui échoue.

#### Scenario: Clé refusée
- **WHEN** la clé enregistrée est refusée par le fournisseur
- **THEN** le test l'indique, sans afficher la clé

### Requirement: Clés enregistrées
Les clés d'API saisies dans l'interface MUST être chiffrées avant d'être écrites dans la base et ne jamais être rendues par l'API, écrites dans un journal ou reprises dans un message d'erreur.

#### Scenario: Lecture des réglages
- **WHEN** les réglages d'un fournisseur sont demandés
- **THEN** la réponse indique seulement qu'une clé existe, sa fin et sa date

#### Scenario: Copie de la base
- **WHEN** le fichier de la base est lu sans la clé de chiffrement
- **THEN** aucune clé d'API n'y est lisible

#### Scenario: Sans comptes
- **WHEN** aucun compte n'existe et que la requête ne vient pas du poste
- **THEN** l'enregistrement d'une clé est refusé

### Requirement: Simple et double passe
L'utilisateur SHALL pouvoir choisir, à tout moment, une lecture directe ou une double passe avec un lecteur et un interprète distincts.

#### Scenario: Passage en double passe
- **WHEN** la double passe est choisie
- **THEN** deux listes sont proposées, et l'interprète peut être un modèle sans vision si l'image ne lui est pas transmise

### Requirement: Montages enregistrés
Le système SHALL enregistrer des combinaisons nommées de fournisseur, de modèles et d'options.

#### Scenario: Choix d'un montage
- **WHEN** un montage est choisi à la soumission
- **THEN** les travaux utilisent exactement ses réglages
