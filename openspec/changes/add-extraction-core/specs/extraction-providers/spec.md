# extraction-providers

## ADDED Requirements

### Requirement: Contrat commun
Tout fournisseur SHALL recevoir une image, une consigne et un schéma, et rendre soit des données conformes au schéma, soit une erreur explicite.

#### Scenario: Réponse conforme
- **WHEN** le modèle rend un JSON conforme au schéma du profil
- **THEN** l'extraction est enregistrée avec le fournisseur, le modèle et la durée

#### Scenario: Réponse non conforme
- **WHEN** le modèle rend un JSON invalide ou non conforme
- **THEN** le travail passe en erreur, la réponse brute est conservée et aucune donnée n'est présentée comme valide

### Requirement: Fournisseurs disponibles
Le système SHALL proposer Ollama, Gemini, OpenAI et Mistral, avec Ollama local comme choix par défaut.

#### Scenario: Aucun réglage
- **WHEN** un travail est soumis sans préciser de fournisseur
- **THEN** il utilise Ollama à l'adresse locale par défaut

#### Scenario: Ollama sur une autre machine
- **WHEN** une adresse de serveur Ollama est configurée
- **THEN** les appels vont à cette adresse sans autre changement

### Requirement: Ollama reste local
Avec le fournisseur Ollama, le système MUST NOT envoyer une image à un modèle que le serveur Ollama relaie vers un service distant. La vérification MUST précéder tout envoi.

#### Scenario: Modèle cloud nommé comme tel
- **WHEN** le modèle demandé finit par `-cloud` ou `:cloud`
- **THEN** il est refusé sans aucun appel, avec l'explication que l'image quitterait la machine

#### Scenario: Modèle cloud sous un autre nom
- **WHEN** le serveur Ollama déclare le modèle demandé comme distant
- **THEN** il est refusé avant l'envoi de l'image

#### Scenario: Vérification impossible
- **WHEN** le serveur Ollama ne permet pas de savoir si le modèle est local
- **THEN** l'image n'est pas envoyée

### Requirement: Travaux longs
Un appel à un modèle local MUST pouvoir durer plus de cinq minutes, jusqu'au délai configuré pour le travail.

#### Scenario: Modèle lent
- **WHEN** un modèle met huit minutes à répondre et que le délai est de quinze
- **THEN** l'extraction aboutit

#### Scenario: Délai dépassé
- **WHEN** le délai du travail est atteint
- **THEN** l'appel est interrompu et le travail passe en erreur « délai dépassé »

### Requirement: Erreurs explicites
Le système SHALL distinguer serveur injoignable, modèle absent, clé manquante ou refusée, quota dépassé et sortie dégénérée (boucle de répétition).

#### Scenario: Modèle non installé
- **WHEN** le modèle Ollama demandé n'est pas installé
- **THEN** l'erreur nomme le modèle et la commande pour l'installer

#### Scenario: Surcharge passagère
- **WHEN** un fournisseur distant répond par une erreur de surcharge
- **THEN** l'appel est retenté avec un délai croissant, cinq tentatives au plus par appel

### Requirement: Secrets
Les clés d'API MUST venir de l'environnement et ne jamais apparaître dans la base, les journaux, les réponses de l'API ni les messages d'erreur.

#### Scenario: Clé absente
- **WHEN** un travail demande un fournisseur distant sans clé configurée
- **THEN** il échoue aussitôt avec le nom de la variable attendue, sans appel réseau
