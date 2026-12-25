## Why

L'extension Chrome propose une lecture en deux passes (« Ollama OCR + LLM ») : un modèle transcrit la page, un second structure la transcription. Le noyau ne l'a pas reprise. Elle permet d'associer un petit modèle lecteur et un petit modèle interprète là où un grand modèle de vision est trop lent ou trop lourd.

## What Changes

- Nouveau fournisseur local `ollama-ocr` ; le modèle demandé nomme le couple « lecteur+interprète ».
- Couple par défaut : `qwen3-vl:4b-instruct+bonsai-2:9b`.
- Suffixe `+image` : l'interprète reçoit la page en plus de la transcription.
- La transcription est conservée dans la réponse brute.
- Lecteur facultatif `apple-vision` (macOS) à la place du modèle lecteur, par un programme Swift compilé à part.
- L'adresse `OLLAMA_URL` vaut pour tous les fournisseurs locaux.

Hors périmètre : retailler l'image à 2200 px avant la lecture, couper la fin répétée d'une transcription et la garder (l'extension le fait), choisir les deux modèles dans une interface, rendre les positions du texte, lire sur un autre Mac que celui du service.

## Capabilities

### New Capabilities

Aucune.

### Modified Capabilities

- `extraction-providers` : ajout de la double passe.

## Impact

`src/providers/` (nouveaux fichiers `ollama-ocr.ts` et `apple-vision.ts`, fonctions d'Ollama partagées), `tools/apple-vision-ocr.swift`, `src/store/runner.ts` et `src/eval/command.ts` (adresse Ollama). Ni le contrat `Provider`, ni la base, ni l'API ne changent. Les deux modèles doivent être installés.
