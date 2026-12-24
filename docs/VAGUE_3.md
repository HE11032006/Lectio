# Lectio — Troisième vague

Évolutions Rust/Tauri de la troisième vague (documents, embeddings, workspaces, thread panel, live runtime). Ici, on garde nos invariants : import **atomique** (rien de visible tant que l'import n'a pas réussi), 100 % local, SQLite unique.

## 15. Flux d'import des documents

Flux transposé à notre pipeline synchrone `ingest_pdf` :

- **Validation avant copie** : suffixe `.pdf` uniquement (notre bibliothèque ne gère que le PDF), signature `%PDF-` vérifiée sur les premiers octets. Tout échec nettoie le fichier temporaire.
- **Hash streamé** : lecture par blocs de 64 Ko, hash **BLAKE3** (notre choix, plus rapide que SHA-256 à sécurité au moins égale) calculé pendant la lecture. Copie gérée elle aussi streamée vers `<hash>.pdf.tmp`, puis renommage atomique dans `workspaces/<workspace_id>/pdfs/`.
- **Déduplication** : `dedup_key = content_hash` par workspace. Ré-importer le même fichier retourne le document existant au lieu de créer un doublon (sauf s'il est en échec ou annulé).
- **Statuts** : `pending → processing → ready/failed/cancelled` existent dans `DocumentStatus` (aux côtés de nos statuts métier historiques `indexed/partial/unsearchable/unavailable`, conservés pour compatibilité des bases existantes). L'import restant **atomique et synchrone**, la ligne n'est créée qu'après extraction réussie, avec un statut final `indexed/unsearchable` écrit dans la même transaction que pages+chunks ; en cas d'échec, la copie gérée créée pour l'occasion est supprimée et aucune ligne n'apparaît. `failed`/`cancelled` restent disponibles via `update_document_status` (réservés aux évolutions asynchrones).
- **Suppression** : refusée tant que le document est `pending`/`processing` ; sinon lignes en cascade + fichier géré supprimé après commit.
- **Annulation** : hors vague, `import_pdf` s'exécute en `spawn_blocking` avec un `AtomicBool` ; `cancel_import` interrompt l'extraction. L'import reste atomique (pas de ligne SQLite tant que l'extraction n'est pas finie).

## 16. Modèle Document

Nouveaux champs persistés (migration douce `ALTER TABLE` comme pour `icon`) :

| Champ | Rôle |
|---|---|
| `workspace_id` | Bibliothèque d'appartenance (défaut 1, voir §18) |
| `document_type` | `FILE` / `NOTE` / `ARTIFACT` |
| `content_hash` | Hash du contenu (= `dedup_key`) |
| `dedup_key` | Clé de déduplication par workspace |
| `document_metadata` | JSON libre (mime, taille, suffixe…) |
| `folder_id` | Dossier de la bibliothèque (null = racine, dossiers = vague suivante) |
| `embedding_index_id` | Index d'embeddings utilisé (voir §17) |
| `error_message` | Raison d'échec quand le statut est `failed` |

Suffixes supportés : **`.pdf` uniquement** pour l'instant (les autres formats nécessiteraient des parseurs que nous n'avons pas).

## 17. Embedding local

Le provider reste **Ollama** (`/api/embed`), avec un index d'embeddings versionné :

- `EmbedderSpec` (id = modèle, provider, dimensions, préfixes `query`/`document`, batch 32, normalisation L2) sérialisé en JSON et stocké dans la table `embedding_indexes` avec états `ACTIVE / BUILDING / RETIRED`.
- Un seul index actif ; un même spec réutilise l'index actif existant, changer de modèle retire l'ancien (`RETIRED`) et en crée un nouveau (`ACTIVE`). Les documents et les chunks (`chunk_embeddings.embedding_index_id`) gardent la référence de l'index qui les a vectorisés tant qu'ils n'ont pas été ré-embeddés.
- `embed_query` / `embed_documents` appliquent les préfixes ; les vecteurs sont normalisés avant stockage (déjà le cas dans `upsert_chunk_embeddings`).
- Défaut Lectio : **`onnx:multilingual-e5-small`** embarqué (Xenova, ONNX quantifié, tract CPU) pour indexer et chercher sans Ollama. Alternative Ollama : `bge-m3`, `nomic-embed-text`, etc. Changer de modèle n'altère pas les vecteurs existants tant que la réindexation n'a pas été lancée. Le chat reste Ollama.
- Hors vague : un bundle ONNX (`model.onnx` + `tokenizer.json` dans `models_dir/<nom>`) apparaît comme `onnx:<nom>` ; s'il est choisi, l'indexation n'a plus besoin d'Ollama. Sinon, Ollama arrêté ⇒ BM25 seul.

## 18. Workspaces

- Table `workspaces` (id, name, timestamps). Un workspace **par défaut id=1** est créé à l'ouverture de la base : comportement inchangé pour les installs actuelles ; il ne peut pas être supprimé.
- Documents rattachés par `workspace_id` (défaut 1) ; chaque workspace possède son dossier managé `workspaces/<id>/pdfs/`.
- API Tauri : `list_workspaces`, `create_workspace`, `rename_workspace`, `delete_workspace` (supprime ses documents, leurs fichiers gérés, puis le dossier racine managé du workspace). `import_pdf` accepte un `workspaceId` optionnel (défaut 1).
- Le sélecteur de workspace dans l'UI est minimal pour cette vague : liste + création dans la barre latérale de l'espace de travail, et l'import PDF cible le workspace sélectionné ; le filtrage fin par workspace des écrans existants viendra ensuite.

## 19. ThreadPanel (frontend)

Découpage du centre de chat en composants dans `App.tsx` :

- `ThreadWelcome` : état vide (composer seul, centré).
- `ChatViewport` : le conteneur défilant des messages (`#messages-container`, auto-scroll par ref).
- `UserMessage` / `AssistantMessage` : rendus par message, avec `CitationProvider` (contexte citations + callback d'ouverture) alimentant `CitationAwareText`.
- Actions par message : copie presse-papier et horodatage relatif (date complète en infobulle).

## 20. LiveThreadRuntime (frontend)

Runtime de chat sans bibliothèque externe :

- `LiveRunStore` externe (abonnement + snapshot) alimenté par les frames `chat-stream` : il tient le **pair optimiste** `[user, assistant]` en cours de génération.
- `composedThread(persistés, pair)` = messages persistés + assistant en cours (remplace le couple `streamingText` séparé).
- `isRunning` dérive de la présence du pair et pilote l'état occupé du composer (bouton stop, envoi bloqué) ; à `done`, l'historique persisté reprend la main et le pair est effacé.
- Le rejeu `follow_run` remplit le même store après un rechargement : s'il y a des frames à rejouer et pas encore de pair, le pair est reconstruit depuis les deux derniers messages persistés (question + réponse en cours) avant d'appliquer les frames.

## 21. Paramètres — modèles locaux et mises à jour

- `list_local_models` interroge Ollama (`GET /api/tags`) puis complète chaque modèle avec ses capacités déclarées (`POST /api/show` : `completion`, `vision`, `tools`, `thinking`, `embedding`). L'UI sépare ainsi modèles de chat et modèles d'embedding, et affiche des tags honnêtes (Vision, Raisonnement, Outils, Embedding) issus du moteur local.
- `list_local_models` et `pull_local_model` utilisent l'URL Ollama configurée (`ollama_base_url`) et non plus seulement `LocalLlmConfig::default()`.
- L'onglet « Modèles de chat » et l'onglet « Embedding » listent les modèles détectés, permettent d'en activer un (persisté dans `chat_model` / `embed_model`) et de télécharger une entrée du catalogue via `pull_local_model`.
- La configuration initiale réutilise le même panneau de modèles (détection automatique Ollama au démarrage, catalogue avec téléchargement) pour le chat et l'embedding ; la section « Modèle de la voix » affiche honnêtement l'état de détection Whisper + FFmpeg sans simuler de sélection vocale tant qu'aucun moteur vocal dédié n'est branché.
- Changer de modèle d'embedding nécessite une réindexation explicite : la commande `reindex_all_documents_vectors` ré-embedde tous les documents avec le modèle actif (nouvel index `ACTIVE`, ancien `RETIRED`) et renvoie le nombre de passages traités.
- `app_version` expose la version locale ; `check_for_updates` interroge à la demande la dernière release GitHub du dépôt (`HE11032006/RAG-IA`) et renvoie `{ currentVersion, latestVersion, updateAvailable, releaseUrl }`. Aucune requête n'est faite sans clic ; une absence de release ou une erreur réseau est affichée telle quelle.

## 22. Espace de travail — finitions du chat et du Studio

- Arrondis adoucis (`rounded-sm`) sur tous les contrôles de l'espace de travail : en-tête, barre de recherche, sélecteurs de modèle/effort, cartes de sources, tuiles Studio, saisie, modales de citation et de note.
- Traits et filets doux : `.setup-panel`, `.soft-field`, `.soft-menu`, `.soft-card`, `.soft-divider-{t,b,r,l}` avec ombrages légers en ton sauge/papier.
- Survol des boutons : léger voile et élévation chaude (brun sauge) immédiat sur tous les boutons actifs.
- État vide de conversation : carte centrée (`EmptyState`) avec salutation, suggestions rapides et compositeur, au lieu d'une bulle isolée.
- Recherche dans la conversation (`ConversationSearch`) : champ de saisie, décompte des occurrences, navigation précédente/suivante, surlignage des matchs dans les messages et carte rail de navigation latérale (carte au survol).
- État d'erreur (`ErrorState`) : message honnête avec bouton « Réessayer » et indicateur de nouvelle tentative.
- Chaîne de pensée (`ChainOfThought`) : steps dépliables avec loader animé (« Réflexion… », rédaction…) pendant la génération de la réponse.
- Sources citées : composants `Source` / `SourceTrigger` / `SourceContent` avec infobulle au survol (aperçu du document et de la page citée).
- Barre de retour (`FeedbackBar`) : « utile / pas utile » sous chaque réponse de l'assistant, stockée localement par message, non bloquante.
- Loaders (`Loader`) : pulsation et écriture durant la réflexion, et shimmer durant la création d'un artefact Studio.
- Studio : clic sur un outil (quiz, flashcards, etc.) ouvre une carte centrée de configuration plutôt qu'un panneau en bas ; toasts d'artefact et alertes de configuration harmonisés.

## Hors périmètre de cette vague (fait ensuite)

Ces points étaient hors vague 3 ; ils sont maintenant branchés :

- **Dossiers** : `folder_id` + table `library_folders`, UI sur l’écran notebooks (filtre, création, déplacement).
- **ONNX** : bundles `model.onnx` + `tokenizer.json` sous `models_dir`, id `onnx:<dossier>`, exécutés avec `tract-onnx` (sans DLL `ort`). Sans bundle, la liste embedding reste honnête. La recherche chat utilise ces vecteurs (hybride RRF) quand l’embedder répond.
- **Import annulable** : extraction interrompue via `AtomicBool` / `cancel_import` ; copie gérée supprimée, aucune ligne SQLite si l’annulation a lieu avant l’insert atomique.
