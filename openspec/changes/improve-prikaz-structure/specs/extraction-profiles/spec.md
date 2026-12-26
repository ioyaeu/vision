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
