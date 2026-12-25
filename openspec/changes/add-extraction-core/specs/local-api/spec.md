# local-api

## ADDED Requirements

### Requirement: Opérations exposées
L'API SHALL permettre de lister les profils et les fournisseurs, soumettre un document, suivre un travail, lire une extraction, enregistrer une relecture, annuler et relancer un travail.

#### Scenario: Suivi d'un travail
- **WHEN** un client demande un travail par son identifiant
- **THEN** il reçoit son état, sa progression éventuelle et, s'il est terminé, l'extraction

#### Scenario: Identifiant inconnu
- **WHEN** un client demande un travail qui n'existe pas
- **THEN** il reçoit une erreur « introuvable »

### Requirement: Accès local uniquement
Tant qu'aucune authentification n'existe, l'API MUST n'écouter que sur la boucle locale, refuser de démarrer sur toute autre adresse, et refuser toute requête dont l'origine n'est pas dans la liste autorisée.

#### Scenario: Écoute sur le réseau demandée
- **WHEN** le service est configuré pour écouter sur une adresse autre que la boucle locale
- **THEN** il refuse de démarrer et explique que l'authentification est requise

#### Scenario: Origine non autorisée
- **WHEN** une page web quelconque appelle l'API depuis le navigateur
- **THEN** la requête est refusée

#### Scenario: Client sans origine
- **WHEN** un outil en ligne de commande appelle l'API sans en-tête d'origine
- **THEN** la requête est acceptée

### Requirement: Entrées bornées
L'API SHALL refuser une image dépassant la taille maximale configurée ou d'un format non pris en charge.

#### Scenario: Fichier trop gros
- **WHEN** une image dépasse la taille maximale
- **THEN** la soumission est refusée sans rien écrire sur le disque

### Requirement: Ligne de commande
Le service SHALL se lancer, soumettre un dossier d'images et afficher l'état de la file depuis une commande.

#### Scenario: Soumission d'un dossier
- **WHEN** l'utilisateur soumet un dossier d'images avec un profil
- **THEN** un document est créé avec une page par image, dans l'ordre des noms de fichiers
