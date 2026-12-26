## ADDED Requirements

### Requirement: Règles de bloc ouvert et de balisage
Un profil SHALL pouvoir déclarer, dans ses règles d'assemblage, qu'un bloc reste ouvert jusqu'à un champ de fin et que ses textes portent un sous-ensemble de Markdown. Le système MUST refuser au chargement un profil qui déclare la première règle sans champ de fin, ou un balisage inconnu.

#### Scenario: Règle sans champ de fin
- **WHEN** un profil déclare le bloc ouvert jusqu'à sa fin sans déclarer de champ de fin
- **THEN** le chargement échoue avec une erreur qui nomme le profil et la règle

#### Scenario: Balisage inconnu
- **WHEN** un profil déclare un balisage autre que Markdown
- **THEN** le chargement échoue avec une erreur qui nomme le profil

### Requirement: Un segment par ordre
La consigne du profil des ordres SHALL demander un segment par ordre présent sur la page, jamais par section, les intertitres, emphases et remarques étant rendus dans le texte par le sous-ensemble de Markdown, à l'identique dans le texte moderne et dans sa réécriture en orthographe d'origine.

#### Scenario: Exemple de la consigne
- **WHEN** l'exemple de sortie de la consigne est validé contre le schéma du profil
- **THEN** il est valide, et montre un intertitre et une remarque dans les deux textes

#### Scenario: Consignes de traduction
- **WHEN** un ordre balisé est traduit
- **THEN** la consigne demande de garder le balisage et les marques de liste à l'identique

### Requirement: Signature en orthographe d'origine
Le profil des ordres SHALL demander, pour chaque segment signé, la signature et sa réécriture mot pour mot en orthographe d'origine, vide quand le segment n'est pas signé. Une page lue avant ce champ MUST rester assemblable, relisible et enregistrable.

#### Scenario: Page lue avant le champ
- **WHEN** une page lue sans ce champ est rouverte à la relecture
- **THEN** le champ est proposé vide, sans compter comme une modification, et la page s'enregistre

### Requirement: Champ montré à la fin d'un texte
Un profil SHALL pouvoir déclarer, pour un texte de ses blocs, le champ gardé avec le bloc que l'interface montre à la fin de ce texte. Le système MUST refuser au chargement une déclaration qui ne nomme pas un texte du bloc ou un champ gardé avec lui.

#### Scenario: Déclaration invalide
- **WHEN** la règle nomme un texte ou un champ que le profil ne déclare pas
- **THEN** le chargement échoue avec une erreur qui nomme le profil et la règle
