# Lectio

Assistant de révision **local** pour tes PDF. Tu importes un cours, tu poses des questions, tu vois **la page** d’où vient la réponse. Rien n’est envoyé dans le cloud : SQLite, embeddings sur la machine, chat via [Ollama](https://ollama.com) sur `localhost`.

Version **0.1.0** · Windows (Tauri 2) · licence MIT


## Sommaire

1. [Le problème](#1-le-problème)
2. [Pour qui](#2-pour-qui)
3. [Comment c’est implémenté](#3-comment-cest-implémenté)
4. [Fonctionnalités](#4-fonctionnalités)
5. [Avantages](#5-avantages)
6. [Ce qui n’est pas encore fait](#6-ce-qui-nest-pas-encore-fait)
7. [Perspectives](#7-perspectives)
8. [Prérequis et lancement](#8-prérequis-et-lancement)
9. [Licence](#9-licence)
10. [Contributions](#10-contributions)


## 1. Le problème

Réviser un PDF long (cours, rapport, code) se heurte souvent à ça :

- les chatbots **envoient le fichier** (ou des extraits) à un service distant ;
- les « IA documents » mélangent **invention** et citations, sans page vérifiable ;
- les outils 100 % locaux sont soit trop gros (moteur LLM embarqué), soit trop pauvres (plein-texte sans sémantique).

Lectio vise le milieu : **tes fichiers restent chez toi**, la recherche est **lexicale + vectorielle**, et chaque réponse s’appuie sur des **passages avec numéro de page**. Le chat a besoin d’Ollama ; l’indexation, non (embedder embarqué).


## 2. Pour qui

- **Étudiants** qui veulent interroger un polycopié et retomber sur la bonne page.
- **Toute personne** qui refuse de coller des documents sensibles dans un navigateur.
- **Développeurs** qui veulent un RAG desktop lisible (Rust + React), pas une boîte noire.

Ce n’est **pas** un outil de recherche web, ni un éditeur PDF, ni un LLM autonome sans Ollama.


## 3. Comment c’est implémenté

Trois couches, un seul métier :

| Couche | Où | Rôle |
|---|---|---|
| Interface | `frontend_web/` (React 19, Vite, Tauri 2) | Notebooks, workspace 3 colonnes, Studio, paramètres |
| Shell | `frontend_web/src-tauri/` | Commandes Tauri, fichiers, événements (`chat-stream`, `pull-progress`) |
| Cœur | `crates/core-rag/` | SQLite, import PDF, BM25/FTS5, embeddings, sessions |
| CLI | `crates/cli/` (`textocr-cli`) | Même cœur, sans UI, pour le debug |

**Import.** PDF uniquement. Signature `%PDF-`, hash BLAKE3, copie gérée, **atomique** : rien n’apparaît en base tant que l’extraction n’a pas réussi. Annulable (`cancel_import`). Pdfium pour le texte et les aperçus.

**Recherche.** Hybride : BM25 (FTS5) + vecteurs, fusion RRF. Sans vecteurs → BM25 seul. Citations = `document_id` + page.

**Embeddings.** Défaut : `onnx:multilingual-e5-small` (ONNX quantifié, tract CPU, **sans DLL**). Préfixes e5 `query:` / `passage:`. Ollama (`bge-m3`, etc.) reste une option ; changer de modèle exige une **réindexation explicite**.

**Chat.** Ollama sur `127.0.0.1:11434`. Au lancement, Lectio ping `/api/tags`. Absent → bandeau + lien de téléchargement, **pas d’installeur silencieux**. L’app n’embarque pas de LLM de génération. Boucle outils (`search_sources`, `read_document`), streaming, citations.

**Données.** Un SQLite dans le dossier bibliothèque (`library_dir.txt` dans le répertoire app). Dossiers (`library_folders`), sessions, artefacts Studio. Diagnostic exportable **sans** texte des PDF.

Schéma mental :

```
PDF → Pdfium → pages + chunks → SQLite (FTS5 + vecteurs e5)
                                      ↓
Question → BM25 + e5 → RRF → passages + pages
                                      ↓
                         Ollama (si présent) → réponse citée
```

Détail métier : [docs/glossaire.md](docs/glossaire.md). Décisions v3 : [docs/VAGUE_3.md](docs/VAGUE_3.md). Branchement UI : [docs/TODO_BRANCHEMENT.md](docs/TODO_BRANCHEMENT.md).


## 4. Fonctionnalités

**Bibliothèque**

- Import PDF atomique, déduplication par hash, annulation
- Dossiers (arbre, glisser-déposer), icônes, renommer / supprimer / réindexer
- Aperçus de pages, citations cliquables vers le bon PDF

**Questions**

- Chat par document, sessions, titre éditable
- Recherche hybride, effort (rapide / équilibré / approfondi)
- Streaming, citations inline, chaîne de pensée repliable
- Dictée si Whisper est détecté ; sinon message honnête

**Studio**

- Notes, quiz QCM, fiches recto/verso, carte mentale
- Export Word (`.docx`) et PDF A4 locaux
- Podcast : script JSON + synthèse SAPI sur Windows (`.wav`)

**Réglages**

- Thèmes clair / sombre, profil, modèles Ollama listés réellement
- Pull de modèle avec barre de progression
- Dossier bibliothèque, cache d’aperçus, diagnostic
- OCR (Tesseract) et Whisper : **détectés**, jamais simulés
- Bouton Web : présent mais **inactif** (hors ligne strict)

**Onboarding**

- Première config persistée (SQLite)
- Détection Ollama / OCR / audio au lancement


## 5. Avantages

- **Local par conception.** Pas de compte, pas d’API cloud pour le RAG.
- **Vérifiable.** Une réponse sans page n’est pas le produit.
- **Léger côté LLM.** Embedder ~130 Mo, pas un runtime de génération de 1–2 Go.
- **Honnête.** Ce qui n’existe pas est marqué indisponible (Web, OCR, Whisper).
- **Un cœur, deux faces.** L’UI et `textocr-cli` partagent `core-rag`.


## 6. Ce qui n’est pas encore fait

À prendre au sérieux, pas comme une liste de « bientôt magique » :

| Sujet | État |
|---|---|
| Formats hors PDF (Word, HTML, notes brutes) | Non |
| Recherche web | Désactivée, volontairement |
| Chat **sans** Ollama | Non : pas de llama.cpp embarqué |
| OCR / Whisper / FFmpeg | Optionnels, à installer à part |
| GPU pour l’embedder | CPU (tract) |
| Workspaces multiples dans l’UI | Table SQL + API ; filtrage fin d’écran incomplet |
| Installeur grand public | Tauri `bundle` ; les poids e5 se téléchargent via script |
| macOS / Linux | Non prioritaire ; SAPI = Windows |
| Mises à jour auto | Vérification GitHub **à la demande** seulement |

Le branchement UI ↔ Rust du périmètre actuel est **fait** (voir `docs/TODO_BRANCHEMENT.md`).


## 7. Perspectives

Pistes possibles, **pas** des engagements :

- Packager un installeur Windows avec e5 déjà présent
- Affiner les workspaces (plusieurs bibliothèques dans l’UI)
- Autres formats **si** un parseur local propre existe
- Embedder GPU optionnel, sans casser le chemin CPU
- Chat 100 % hors Ollama seulement si on accepte le poids d’un runtime de génération
- OCR plus intégré pour les scans, toujours local


## 8. Prérequis et lancement

**Besoin**

- Rust (édition 2024, rustc ≥ 1.85)
- Node.js + npm
- Windows pour l’app desktop
- [Ollama](https://ollama.com/download) **pour le chat** (un modèle type `qwen2.5:3b`)
- Poids e5 (recherche sémantique) :

```powershell
powershell.exe -File scripts/fetch_bundled_embedder.ps1
```

**App**

```powershell
cd frontend_web
npm install
npm run tauri dev
```

Vérifs (à lancer toi-même) :

```powershell
cargo check --manifest-path crates/core-rag/Cargo.toml
cargo check --manifest-path frontend_web/src-tauri/Cargo.toml
cargo test --manifest-path crates/core-rag/Cargo.toml
cd frontend_web; npx tsc --noEmit
```

**CLI** (optionnel) : `textocr-cli <db_path> list|import|search|settings|models|capabilities`.

Les fichiers `model.onnx` et `tokenizer.json` ne sont **pas** dans git. `tauri build` les copie dans l’installeur s’ils sont présents (`bundle.resources`).


## 9. Licence

Lectio est sous **[MIT](LICENSE)** (déclarée aussi dans le `Cargo.toml` du workspace).

Tu peux utiliser, modifier et redistribuer le code, y compris dans un produit fermé, à condition de conserver l’avis de copyright et la licence. Les PDF importés restent **les tiens** ; Lectio n’accorde aucun droit sur tes documents.

Modèle d’embedding : **multilingual-e5-small** (conversion ONNX Xenova), soumis à **sa propre licence** côté Hugging Face — à respecter si tu redistribues les poids.


## 10. Contributions

Les issues et pull requests sont bienvenues. Avant d’écrire du code :

1. Lire [docs/METHODE_TRAVAIL.md](docs/METHODE_TRAVAIL.md).
2. Une fonctionnalité absente se **dit absente** : pas de bouton décoratif.
3. Un changement = un groupe logique = un commit (messages courts, ex. `feat: store historique`).
4. Mettre à jour la doc du même coup si le comportement décrit change.
5. Rust : pas de `unwrap` / `panic` (lints du workspace). Tests dans le module concerné quand c’est possible.

**Périmètre.** PDF, local, citations à la page. Une PR « recherche web » ou « LLM cloud » ira à l’encontre du produit.

Pour discuter d’une idée avant le code, ouvre une issue sur [HE11032006/RAG-IA](https://github.com/HE11032006/RAG-IA).
