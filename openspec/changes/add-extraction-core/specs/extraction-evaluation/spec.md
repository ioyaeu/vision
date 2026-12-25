# extraction-evaluation

## ADDED Requirements

### Requirement: Jeu de référence
Le système SHALL lire un jeu de pages relues au format JSONL produit par l'extension (une image et la fiche relue par ligne).

#### Scenario: Ligne illisible
- **WHEN** une ligne du fichier n'est pas exploitable
- **THEN** elle est comptée comme rejetée, avec son numéro, et l'évaluation continue

### Requirement: Échantillon reproductible
L'évaluation MUST tirer son échantillon à partir d'une graine, et garder ensemble les pages qui partagent un nom de personne.

#### Scenario: Même graine
- **WHEN** l'évaluation est relancée avec la même graine et la même taille
- **THEN** les mêmes pages sont sélectionnées

### Requirement: Rapport par champ
Le système SHALL produire, par fournisseur et par modèle, le taux d'accord de chaque champ avec la version relue, le nombre de personnes en trop ou manquantes, le taux d'échec et la durée par page.

#### Scenario: Nom lu à une lettre près
- **WHEN** aucun nom identique n'existe et qu'un seul mot d'au moins quatre lettres diffère d'une lettre (remplacée, ajoutée ou retirée) ou de deux lettres voisines inversées
- **THEN** les deux personnes sont appariées et comptées comme approximatives, et le champ du nom reste discordant

#### Scenario: Page en échec
- **WHEN** l'extraction d'une page échoue
- **THEN** ses personnes de référence sont comptées comme non évaluées, hors des taux par champ, et sa durée n'entre ni dans la moyenne ni dans la médiane

#### Scenario: Différence de forme
- **WHEN** la proposition et la référence ne diffèrent que par la casse, les espaces ou un synonyme connu (`Femme` pour `F`)
- **THEN** le champ est compté comme concordant, et le cas est compté à part comme « écart de forme »

### Requirement: Rapport sans données personnelles
Le rapport MUST ne contenir que des comptes et des taux, jamais de valeurs extraites.

#### Scenario: Rapport partagé
- **WHEN** un rapport est généré
- **THEN** il ne contient aucun nom, date ni adresse issus des documents
