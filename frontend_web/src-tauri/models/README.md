# Embedder embarqué

Lectio inclut **multilingual-e5-small** (ONNX quantifié, Xenova) pour indexer et chercher **sans Ollama**.

Le chat a toujours besoin d’un modèle Ollama. Cet embedder ne répond pas aux questions : il transforme le texte en vecteurs.

Fichiers attendus ici :

- `multilingual-e5-small/model.onnx`
- `multilingual-e5-small/tokenizer.json`

Ils ne sont pas versionnés (trop lourds). Depuis la racine du dépôt :

```powershell
.\scripts\fetch_bundled_embedder.ps1
```

Puis `tauri build` les copie dans l’installeur via `tauri.conf.json` → `bundle.resources`.
