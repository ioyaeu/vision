## ADDED Requirements

### Requirement: Double passe locale
Le système SHALL proposer un fournisseur local `ollama-ocr` qui fait transcrire la page par un modèle lecteur, puis structurer la transcription par un modèle interprète. Le modèle demandé MUST s'écrire `lecteur+interprète` ou `lecteur+interprète+image`.

#### Scenario: Transcription seule
- **WHEN** le modèle est `lecteur+interprète`
- **THEN** seul le lecteur reçoit l'image, et l'interprète reçoit la consigne du profil, la transcription et le schéma

#### Scenario: Transcription et image
- **WHEN** le modèle finit par `+image`
- **THEN** l'interprète reçoit aussi l'image

#### Scenario: Modèle mal écrit
- **WHEN** le modèle ne nomme pas un lecteur et un interprète
- **THEN** le travail échoue sans aucun appel

#### Scenario: Lecture vide
- **WHEN** la transcription ne contient pas de texte lisible
- **THEN** le travail échoue et l'interprète n'est pas appelé

### Requirement: Traçabilité de la lecture
La réponse brute d'une double passe SHALL contenir la transcription et la réponse de l'interprète, y compris quand celle-ci est illisible.

#### Scenario: Réponse illisible
- **WHEN** l'interprète ne rend pas un JSON
- **THEN** la transcription et sa réponse sont conservées avec l'erreur

### Requirement: Modèles locaux pour les deux passes
Les règles qui gardent les images sur les machines de l'utilisateur MUST s'appliquer au lecteur et à l'interprète, avant tout envoi.

#### Scenario: Interprète relayé
- **WHEN** l'un des deux modèles est relayé vers un service distant
- **THEN** aucune image n'est envoyée

### Requirement: Lecteur Apple Vision facultatif
Sur macOS, le système SHALL accepter `apple-vision` comme lecteur de la double passe. Le reste du système MUST NOT en dépendre.

#### Scenario: Lecture sur macOS
- **WHEN** le modèle est `apple-vision+interprète` et que le programme de lecture est compilé
- **THEN** la page est lue sur le poste et seul l'interprète est demandé à Ollama

#### Scenario: Indisponible
- **WHEN** le programme n'est pas compilé, ou que le service ne tourne pas sur macOS
- **THEN** le travail échoue en disant pourquoi, et pour le premier cas comment le compiler
