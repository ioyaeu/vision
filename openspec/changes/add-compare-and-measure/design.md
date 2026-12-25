## Context

Un travail a aujourd'hui une seule extraction. L'évaluation est une commande qui écrit un rapport. Les JSONL de l'extension contiennent l'image et la fiche relue.

## Goals / Non-Goals

Goals : décider sur des mesures quel montage et quelle consigne utiliser ; ne pas enfermer les données.
Non-Goals : statistiques avancées.

## Decisions

### D1. Plusieurs essais par page
Une page garde tous ses essais (montage, version du profil, consigne, durée). L'un est « retenu » et sert de base à la relecture. Relancer n'efface rien.
Alternative écartée : soumettre à nouveau la page, qui crée des documents en double (c'est ce que les essais manuels ont fait).

### D2. Comparaison
Tableau par champ, une colonne par essai, plus la relecture si elle existe. Les états (juste, différent, manquant, ajouté) sont ceux de l'évaluation.

### D3. Évaluation dans l'interface
Une évaluation est un travail de fond sur un échantillon de pages relues de la base, avec un montage et une version de profil. Son rapport, sans valeurs, est conservé et comparable aux précédents. La commande `eval` reste.

### D4. Import des pages relues
Un JSONL de l'extension devient un document dont chaque page porte une relecture et aucune extraction. L'empreinte de l'image évite les doublons (les jeux actuels en contiennent).

### D5. Export
JSONL au format de l'extension, et CSV à une ligne par personne. Filtrable par document, profil et période. L'export contient des données personnelles : il est demandé explicitement, jamais automatique.

### D6. Champs à risque
Pour chaque champ, part des relectures où la proposition a été corrigée ou vidée, par montage. Au-delà d'un seuil, le champ porte une marque discrète dans le formulaire.

### D7. Sauvegarde
Une archive de la base et des images, créée à la demande, et une restauration au démarrage sur un dossier vide. Les clés chiffrées y restent chiffrées.

## Risks / Trade-offs

- [Une évaluation occupe la file pendant des heures sur processeur] → elle passe après les travaux soumis et peut être suspendue.
- [Import volumineux] → traité par lots, comme la soumission d'un dossier.
