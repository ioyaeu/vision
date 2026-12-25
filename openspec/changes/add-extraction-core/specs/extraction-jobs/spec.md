# extraction-jobs

## ADDED Requirements

### Requirement: File d'attente persistante
Le système SHALL enregistrer chaque page soumise comme un travail et les traiter en arrière-plan dans l'ordre de soumission.

#### Scenario: Soumission d'un lot
- **WHEN** un document de plusieurs pages est soumis
- **THEN** un travail par page est créé à l'état « en attente » et la soumission répond sans attendre le traitement

### Requirement: Reprise après arrêt
Aucun travail MUST être perdu ni refait à tort après un arrêt du service.

#### Scenario: Arrêt pendant un traitement
- **WHEN** le service s'arrête pendant qu'un travail est en cours puis redémarre
- **THEN** ce travail repasse en attente, et les travaux terminés ne sont pas relancés

### Requirement: Cycle de vie
Un travail SHALL être dans l'un des états : en attente, en cours, terminé, en erreur, annulé.

#### Scenario: Annulation
- **WHEN** un travail en attente ou en cours est annulé
- **THEN** il passe à « annulé » et l'appel au modèle en cours est interrompu

#### Scenario: Relance
- **WHEN** un travail en erreur est relancé
- **THEN** une nouvelle tentative est faite et l'erreur précédente reste consultable

### Requirement: Contexte entre pages
Dans un document, le traitement d'une page SHALL pouvoir recevoir le résultat de la page précédente.

#### Scenario: Deuxième page d'un dossier
- **WHEN** la page 2 d'un document est traitée après la page 1
- **THEN** la consigne contient les données extraites de la page 1

### Requirement: Proposition et relecture séparées
Le système MUST conserver la proposition du modèle sans jamais la modifier, et enregistrer chaque relecture à part.

#### Scenario: Correction par le relecteur
- **WHEN** une relecture modifie deux champs
- **THEN** la proposition d'origine reste intacte et la différence entre les deux est consultable

#### Scenario: Auteur enregistré
- **WHEN** une soumission ou une relecture est enregistrée
- **THEN** elle porte l'identifiant de son auteur

#### Scenario: Relecture invalide
- **WHEN** une relecture ne respecte pas le schéma du profil
- **THEN** elle est refusée et rien n'est enregistré

### Requirement: Images dédoublonnées
Deux soumissions de la même image SHALL partager un seul fichier, reconnu par son empreinte.

#### Scenario: Image déjà connue
- **WHEN** une image déjà stockée est soumise de nouveau
- **THEN** aucun nouveau fichier n'est écrit et la page signale l'extraction existante
