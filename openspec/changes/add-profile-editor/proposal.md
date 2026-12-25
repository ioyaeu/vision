## Why

Un profil se crée aujourd'hui en écrivant trois fichiers dans le dépôt. Pour ouvrir l'outil à d'autres usages (articles historiques, indexations), il faut créer et faire évoluer un schéma et ses consignes depuis l'interface, sans perdre le lien entre une relecture et le schéma qui l'a produite.

## What Changes

- Créer, dupliquer, modifier et archiver un profil dans l'interface.
- Chaque enregistrement crée une version ; les versions sont immuables.
- Consignes par modèle, visibles et modifiables, avec une consigne par défaut (l'extension en a, sans pouvoir les modifier).
- Libellés et aide de chaque champ, utilisés par le formulaire de relecture.

Hors périmètre : migration automatique des relectures vers une nouvelle version ; partage de profils entre installations ; règles de validation au-delà du schéma JSON.

## Capabilities

### New Capabilities

- `profile-editor` : édition et versions des profils.

### Modified Capabilities

- `extraction-profiles` : profils enregistrés dans les données, consignes par modèle.

## Impact

`src/profiles/` (deux sources : dépôt et base), `src/store/`, `src/api/`, `web/`. Les profils du dépôt deviennent des modèles en lecture seule.
