## ADDED Requirements

### Requirement: Essais multiples
Le système SHALL conserver plusieurs essais d'extraction pour une même page et en désigner un comme retenu.

#### Scenario: Relance avec un autre montage
- **WHEN** une page est relancée avec un autre montage
- **THEN** le nouvel essai s'ajoute et les précédents restent consultables

### Requirement: Comparaison
L'interface SHALL comparer champ par champ les essais d'une page, et la relecture si elle existe.

#### Scenario: Page relue
- **WHEN** une page relue a deux essais
- **THEN** chaque champ de chaque essai est qualifié par rapport à la relecture

### Requirement: Champs à risque
L'interface SHALL signaler les champs dont les propositions sont souvent corrigées ou vidées à la relecture.

#### Scenario: Champ souvent ajouté à tort
- **WHEN** un champ est vidé par le relecteur dans une grande part des pages d'un montage
- **THEN** il est signalé dans le formulaire pour ce montage
