## Context

L'extension découvre les modèles par `/api/tags` pour Ollama et par les catalogues des fournisseurs distants, teste la connexion et garde ses clés dans le stockage du navigateur. Ici, les clés seront sur un serveur, à terme accessible à distance.

## Goals / Non-Goals

Goals : choisir un modèle sans en connaître le nom ; savoir avant de lancer si la connexion marche ; ne jamais exposer une clé.
Non-Goals : gérer plusieurs clés par fournisseur.

## Decisions

### D1. Clés chiffrées dans la base
AES-256-GCM (`node:crypto`), un nonce par clé. La clé de chiffrement vient de `VISION_SECRET_KEY` ; à défaut, elle est créée dans un fichier du dossier de données, lisible du seul propriétaire. L'API ne rend jamais une clé : seulement « présente », ses quatre derniers caractères et sa date. Une clé de l'environnement prime sur celle de la base.
Limite à connaître : avec le fichier de clé dans le même dossier que la base, le chiffrement protège une copie de la base seule (sauvegarde, export), pas un accès complet au dossier. Sur le NAS, `VISION_SECRET_KEY` doit être un secret du conteneur.
Alternatives écartées : en clair avec des droits de fichier (refusé par l'utilisateur) ; trousseau du système (absent sur NAS).

### D2. La saisie des clés attend les comptes pour le réseau
Tant qu'il n'y a pas de comptes, les routes de clés ne répondent que sur la boucle locale.

### D3. Liste des modèles par fournisseur
Chaque fournisseur expose `listModels()` : Ollama par `/api/tags` et `/api/show` (vision, raisonnement, relayé ou non), les distants par leur catalogue, filtré sur les modèles qui lisent des images. Résultat gardé en mémoire et rafraîchi à la demande. Les modèles cloud d'Ollama n'apparaissent pas.
Pour l'interprète d'une double passe sans image, les modèles sans vision sont proposés aussi.

### D4. Test de connexion
Un appel sans image : liste des modèles pour un distant (valide la clé), `/api/version` pour Ollama. Le résultat distingue injoignable, clé refusée, quota, succès.

### D5. Simple et double passe en vrais champs
Un travail porte `provider`, `model` et, en double passe, `reader` et `withImage`. Le nom composé reste accepté et est converti. Mieux que l'extension : chaque modèle affiche s'il est local ou distant, sa taille, et la durée médiane mesurée sur ce poste quand elle existe.
Alternative écartée : garder le nom composé, illisible dans une liste.

### D6. Montages
Un montage nomme une combinaison complète. Le sélecteur de la soumission et de la relecture propose d'abord les montages, puis le choix détaillé.

## Risks / Trade-offs

- [Perte de `VISION_SECRET_KEY`] → les clés enregistrées deviennent illisibles ; l'interface le dit et demande de les ressaisir.
- [Catalogues distants changeants] → le champ libre reste disponible.
