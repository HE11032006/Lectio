# Lectio — Ce qu’il reste à brancher (Handoff & Roadmap)

Ce document résume tout ce qui reste à connecter entre le frontend (`frontend_web/src/App.tsx`, `src/components/ui/ai-prompt-box.tsx`) et le backend Rust/Tauri (`crates/core-rag`, `frontend_web/src-tauri/src/lib.rs`).

> [!NOTE]
> **État d'avancement : il ne reste plus beaucoup.**
> - **UI & Thèmes** : layout 3 colonnes à scroll indépendant, thème clair *Sauge & Papier* et thème sombre *Sauge minéral*, modales note/Studio, flashcards style NotebookLM (flip 3D), quiz arrondi avec niveau/nombre de questions et score final, `ChainOfThought` repliable, `TypingIndicator`, `StreamingText`, `InlineCitation`, loader d'import PDF, timestamps corrigés.
> - **Backend & RAG** : onboarding persisté en SQLite, détection et téléchargement asynchrone des modèles Ollama (`list_local_models`, `pull_local_model`), boucle agent Ollama avec outils (`search_sources`, `read_document`) et streaming + citations en direct, CLI `textocr-cli` enrichie (`settings`, `reset-onboarding`, `models`, `capabilities`).
> - **Hors vague** : dossiers, ONNX, import annulable, recherche hybride, `library_dir` réel, paramètres honnêtes, pull Ollama avec progression.

---

## 1. Écran 1 — Accueil (`WelcomeScreen`)
- [x] **Retirer le bouton temporaire `Revoir 1ʳᵉ page`** dans `NotebooksScreen`.
- [x] Brancher le bouton principal (*Importer mes premiers cours*) : onboarding (`setup`), puis import PDF si la bibliothèque est vide.

---

## 2. Écran 2 — Configuration initiale (`InitialSetupScreen`)
Actuellement, les valeurs sont stockées en état React ou `localStorage`. Il faut les persister côté Rust (table `settings` dans SQLite ou fichier `config.json` dans `app_local_data_dir`) :
- [x] **Sélecteurs de dossiers réels** : brancher les boutons *Changer* (`library_dir` et `models_dir`) sur `open({ directory: true })` de `@tauri-apps/plugin-dialog`, et utiliser `library_dir` dans `import_pdf` / `Store::open`.
- [x] **Détection des modèles déjà présents sur le PC** : ajouter une commande Tauri `list_local_models` qui interroge Ollama (`GET http://127.0.0.1:11434/api/tags`) et/ou scanne `models_dir` pour lister les modèles réellement installés.
- [x] **Téléchargement de modèles** : ajouter une commande Tauri `pull_local_model` (`POST http://127.0.0.1:11434/api/pull` en streaming) pour télécharger le modèle de chat + le modèle d’embedding choisis, avec barre de progression.
- [x] **Modules optionnels (OCR & Studio Audio/Vidéo)** : état réel via `check_capabilities`, guide d’installation (Tesseract / Whisper) et bouton Revérifier — jamais simulé.
- [x] **Profil & Thème** : persister `username`, `check_updates` et implémenter le vrai **mode sombre** (thème *Sauge minéral* + `html.dark`).

---

## 3. Écran 3 — Mes notebooks (`NotebooksScreen`)
- [x] **Persistance des icônes / emojis** : stocker l’icône ou l’emoji choisi par `document_id` en base SQLite (colonne `icon` dans `documents`) au lieu de `localStorage` seul.
- [x] **Menu `...` sur les cartes** :
  - Brancher *Supprimer* avec confirmation avant suppression réelle (`delete_document`).
  - Brancher *Modifier le nom* sur `rename_document` (déjà prêt côté Tauri).
  - Ajouter l’action *Réindexer les vecteurs* (`reindex_document_vectors`) dans le menu de la carte si besoin.
- [x] **Suppression des données de démo** : une fois l’onboarding terminé, afficher un état vide propre avec bouton d’import si la bibliothèque est vide (ou garder un mode démo explicite).

---

## 4. Écran 4 — Chat & Espace de travail (`WorkspaceScreen` + `PromptInputBox`)
- [x] **Menu déroulant des modèles dans le chat** :
  - Actuellement, cliquer sur `qwen2.5:3b` dans `PromptInputBox` ouvre les Paramètres.
  - **À faire** : ouvrir un **popover/liste déroulante directement au-dessus du bouton** affichant les modèles locaux détectés sur le PC (via `list_local_models`) pour changer de modèle en 1 clic sans quitter le chat.
- [x] **Titre du chat éditable** :
  - Quand l’utilisateur modifie le titre en haut du chat, appeler la commande Tauri `rename_session` (à exposer depuis `Store::rename_session`).
- [x] **Gestion des sessions dans la barre latérale gauche (`Chats`)** :
  - Brancher le bouton *Nouveau chat* (`create_session`), le changement de session (`get_session_messages`), et la suppression d’une session (`delete_session`).
- [x] **Bouton `Créer une note` (colonne gauche)** :
  - Ouvrir une modale de saisie reliée à `create_note` et rafraîchir la liste des artefacts à droite.
- [x] **Recherche de sources** : champ local qui filtre la liste des PDF importés (plus de sources de démo).
- [x] **Dictée vocale** : le micro enregistre un WAV local puis appelle `transcribe_audio` (Whisper / whisper-cli). Absent = message honnête, pas de simulation.
- [x] **Options du `PromptInputBox`** :
  - Brancher le sélecteur **Effort** (`Rapide`, `Équilibré`, `Approfondi`) sur `ask_document` (ajuster `top_k` du reranker et longueur de contexte/réponse).
  - Brancher le toggle **Web** (ou le désactiver clairement tant que le mode hors ligne strict est actif).
- [x] **Aperçu des pages citées** :
  - Ajouter `document_id` dans `CitationDto` / `CitationRecord` pour que, en mode **multi-sources**, le clic sur une citation ouvre la bonne page du **bon PDF** dans le panneau droit (avec le bouton *Retour* vers Studio déjà en place).

---

## 5. Panneau Studio (Droite du Workspace)
Les outils affichés sont : **Word**, **PDF**, **Carte mentale**, **Fiches**, **Quiz**, **Podcast**.
- [x] **Quiz** : rendre le QCM interactif (cliquer sur A/B/C/D pour vérifier la réponse et voir la page source).
- [x] **Fiches** : affichage structuré (cartes recto/verso ou synthèse Markdown propre) + bouton Copier / Exporter.
- [x] **Carte mentale** : rendu visuel arborescent (liste indentée interactive ou graphe léger).
- [x] **Word** : Markdown → `.docx` (titres et listes), généré dans le shell Tauri.
- [x] **PDF** : Markdown → PDF A4 local (Helvetica WinAnsi, titres sauge).
- [x] **Podcast** : script JSON puis, sur Windows, synthèse SAPI vers `.wav` ; sinon le script Markdown est conservé. Whisper n’est plus un prérequis (c’est de la dictée, pas de la voix).
- [x] **Gestion des artefacts** : permettre de supprimer ou ouvrir en grand un artefact sauvegardé dans la section *Artefacts* (sous le séparateur pointillé).

---

## 6. Écran 5 — Paramètres (`SettingsDialog`)
- [x] **Persister tous les onglets** en base/config locale :
  - *Général* : langue, écran d’ouverture, aperçu automatique au clic sur citation, vérification des mises à jour.
  - *Apparence* : activer réellement le thème **Clair / Sombre** sur toute l’app et la densité d’affichage.
  - *Nom & Profil* : sauvegarder le nom localement.
  - *Gén. de texte* : lister les vrais modèles Ollama détectés + longueur des réponses.
  - *Studio* : configurer les chemins/statuts pour Word, PDF, Podcast (Whisper + FFmpeg) et OCR (Tesseract).
  - *Ressources* : configurer GPU/CPU et threads d’indexation passés au backend.
  - *Stockage* : afficher la vraie taille utilisée sur disque (`library_dir`), bouton *Ouvrir* le dossier dans l’explorateur Windows, et *Vider* le cache d’aperçus.
  - *Signaler un bug* : exporter un fichier de diagnostic local anonymisé.

---

## 7. Hors vague — dossiers, ONNX, import annulable
- [x] **Dossiers** : table `library_folders`, commandes `list_folders` / `create_folder` / `rename_folder` / `delete_folder` / `set_document_folder`. L’écran notebooks filtre par dossier et permet de déplacer un PDF.
- [x] **Embeddings ONNX** : `onnx:multilingual-e5-small` livré avec l’app (`scripts/fetch_bundled_embedder.ps1` + `bundle.resources`). Tract CPU, sans DLL. Le chat reste Ollama.
- [x] **Import PDF annulable** : `import_pdf` tourne en tâche de fond ; le bouton *Annuler* appelle `cancel_import`. Rien n’est persisté si l’extraction est interrompue.
- [x] **Recherche hybride** : `search_sources` / `search_document` font BM25 + vecteurs (Ollama ou ONNX) via RRF, sinon BM25 seul.
- [x] **`library_dir`** : pointeur `library_dir.txt` dans le dossier app ; SQLite et PDF gérés y vivent.
- [x] **Paramètres** : Ouvrir le dossier, vider `page_cache`, exporter un diagnostic sans texte PDF. GPU / web / plugins / Office : texte honnête, plus de boutons décoratifs.
- [x] **Pull Ollama** : flux NDJSON + barre de progression (`pull-progress`).
- [x] **Web** : bouton présent mais inactif (hors ligne strict).
- [x] **Dossiers** : sous-dossiers + glisser-déposer vers un dossier.
