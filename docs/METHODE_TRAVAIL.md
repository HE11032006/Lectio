# Lectio — Méthode de travail

> Comment l'équipe (humain + IA) fait évoluer ce dépôt. Relire avant chaque vague.

## 1. Stack et frontières

- **Desktop** : Tauri 2 + React 19 + TypeScript + Vite (`frontend_web/`).
- **Shell Tauri** : Rust (`frontend_web/src-tauri/src/lib.rs`) — commandes, événements, fichiers.
- **Cœur RAG** : Rust pur (`crates/core-rag/`) — SQLite, FTS5/BM25, embeddings, rerank, import PDF (Pdfium), LLM Ollama local.
- **CLI** : `crates/cli/` réutilise le même cœur.
- Aucun service cloud : tout est local (Ollama sur `localhost:11434`, SQLite, fichiers gérés par l'app).

## 2. Découpage en vagues

Le travail avance par **vagues numérotées** (liste fournie par l'humain, ex. vague 1 : streaming, vague 2 : onboarding/studio/settings/chat, vague 3 : import/documents/embeddings/workspaces/thread panel).

Pour chaque vague :
1. Lire le code existant avant d'écrire (ne pas réinventer ce qui marche).
2. Implémenter dans le fichier Rust/TS directement — pas de « voici le code à copier ».
3. Adapter les concepts étrangers à notre stack et **dire franchement ce qui n'est pas faisable localement** (ex. modèle d'image absent = format marqué indisponible, jamais simulé).
4. Vérifier avant de rendre : `cargo check`, `cargo test`, `tsc --noEmit`, `npm run build`.

## 3. Règles Git (strictes)

- **L'agent ne fait jamais de commit.** Il modifie les fichiers et propose les commandes ; l'humain committe.
- **Un commit par groupe logique** (un fichier, ou plusieurs fichiers qui forment le même groupe), jamais tout en une fois.
- Messages **courts et simples** (ex. `feat: store historique`), pas de longs messages.
- Les commandes de commit sont fournies **dans un seul bloc** PowerShell prêt à copier-coller, dans l'ordre d'exécution.
- `git add -u` est évité au profit de `git add <chemins>` explicites par groupe.

## 4. Style de code

- Rust : pas de `unwrap`/`panic` (lints du workspace), erreurs explicites, noms qui disent le métier.
- Commentaires courts : intention et contraintes uniquement.
- Nouveau comportement = test si possible (tests unitaires dans le module concerné, ex. `store.rs`).
- Frontend : composants par responsabilité dans `App.tsx` (écrans) et `components/` ; pas de fichier fourre-tout nouveau sans raison.

## 5. Documentation

- Ce fichier : la méthode.
- `docs/TODO_BRANCHEMENT.md` : reste à brancher entre frontend et backend.
- `docs/glossaire.md` : vocabulaire métier (copie gérée, session, chunk, source vérifiable…).
- `docs/VAGUE_3.md` : périmètre et décisions de la troisième vague.
- Mettre à jour la doc dans le même changement que le code quand un comportement décrit ici change.

## 6. Honnêteté d'implémentation

- Une fonctionnalité absente est **indisponible et affichée comme telle** (catalogue Studio, capacités OCR/audio).
- Pas de bouton décoratif qui prétend fonctionner.
- En cas d'échec de compilation/test, le dire et corriger avant de livrer la vague.
