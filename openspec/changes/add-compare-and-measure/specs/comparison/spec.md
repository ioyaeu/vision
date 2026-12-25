## ADDED Requirements

### Requirement: Essais multiples
Le système SHALL conserver plusieurs essais d'extraction pour une même page et en désigner un comme retenu, sans changer l'identifiant du travail de la page.

#### Scenario: Relance avec un autre montage
- **WHEN** une page est relancée avec un autre montage
- **THEN** le nouvel essai s'ajoute et les précédents restent consultables

#### Scenario: Essai terminé sur une page non relue
- **WHEN** un nouvel essai se termine avec succès sur une page sans relecture
- **THEN** il devient l'essai retenu de la page

#### Scenario: Essai terminé sur une page relue
- **WHEN** un nouvel essai se termine sur une page qui porte une relecture
- **THEN** l'essai retenu ne change pas tant que l'utilisateur n'en désigne pas un autre, et la relecture reste rattachée à la page

#### Scenario: Suppression d'un essai
- **WHEN** un essai qui n'est pas le dernier de sa page est supprimé
- **THEN** sa proposition et ses erreurs disparaissent, les autres essais et les relectures restent, et si l'essai était retenu le plus récent essai terminé le devient

#### Scenario: Base antérieure
- **WHEN** une base où chaque travail porte une seule proposition est ouverte
- **THEN** chaque travail devient le premier essai, retenu, de sa page sous le même identifiant, avec ses relectures, ses erreurs et sa préparation

### Requirement: Comparaison
L'interface SHALL comparer champ par champ les essais terminés d'une page, et la dernière relecture si elle existe.

#### Scenario: Page relue
- **WHEN** une page relue a deux essais
- **THEN** chaque champ de chaque essai est qualifié par rapport à la relecture, par un état lisible sans la couleur

#### Scenario: Page non relue
- **WHEN** une page sans relecture a deux essais
- **THEN** leurs valeurs sont présentées côte à côte, sans état, et les champs où elles divergent sont signalés

### Requirement: Champs à risque
L'interface SHALL signaler les champs dont les propositions sont souvent corrigées ou vidées à la relecture.

#### Scenario: Champ souvent ajouté à tort
- **WHEN** un champ est vidé par le relecteur dans une grande part des pages d'un montage
- **THEN** il est signalé dans le formulaire pour ce montage
