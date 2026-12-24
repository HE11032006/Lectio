//! Desktop shell for the local, source-first PDF revision application.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use core_rag::{
    discover_onnx_embedders, ingest_pdf_in_workspace_cancellable, rerank_hits, CitationRecord,
    DocumentId, FolderRecord, LocalLlmClient, LocalLlmConfig, LocalModelInfo, MessageRecord,
    MessageRole, NoteKind, NoteRecord, OnnxEmbedder, OnnxEmbedderInfo, PageNumber, PdfBackend,
    PdfiumBackend, SearchHit, SessionId, SessionRecord, Store, StudioKind, TesseractOcr,
    BUNDLED_EMBEDDER_ID, BUNDLED_EMBEDDER_NAME,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// Document metadata safe to expose to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryDocument {
    id: i64,
    title: String,
    page_count: u32,
    icon: Option<String>,
    folder_id: Option<i64>,
}

/// Search hit exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchHitDto {
    chunk_id: i64,
    document_id: i64,
    page_no: u32,
    text: String,
    score: f64,
}

impl From<SearchHit> for SearchHitDto {
    fn from(hit: SearchHit) -> Self {
        Self {
            chunk_id: hit.chunk_id.get(),
            document_id: hit.document_id.get(),
            page_no: hit.page_no.get(),
            text: hit.text,
            score: hit.score,
        }
    }
}

/// Session metadata exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionDto {
    id: i64,
    document_id: Option<i64>,
    title: String,
    created_at: i64,
    updated_at: i64,
}

impl From<SessionRecord> for SessionDto {
    fn from(session: SessionRecord) -> Self {
        Self {
            id: session.id.get(),
            document_id: session.document_id.map(DocumentId::get),
            title: session.title,
            created_at: session.created_at,
            updated_at: session.updated_at,
        }
    }
}

/// Citation exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CitationDto {
    chunk_id: i64,
    document_id: Option<i64>,
    page_no: u32,
    rank: u32,
    score: f64,
}

/// Message exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MessageDto {
    id: i64,
    session_id: i64,
    role: String,
    content: String,
    created_at: i64,
    citations: Vec<CitationDto>,
}

impl From<MessageRecord> for MessageDto {
    fn from(msg: MessageRecord) -> Self {
        Self {
            id: msg.id,
            session_id: msg.session_id.get(),
            role: match msg.role {
                MessageRole::User => "user".to_owned(),
                MessageRole::Assistant => "assistant".to_owned(),
            },
            content: msg.content,
            created_at: msg.created_at,
            citations: msg
                .citations
                .into_iter()
                .map(|c| CitationDto {
                    chunk_id: c.chunk_id.get(),
                    document_id: c.document_id.map(DocumentId::get),
                    page_no: c.page_no.get(),
                    rank: c.rank,
                    score: c.score,
                })
                .collect(),
        }
    }
}

/// Saved note or Studio artifact exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteDto {
    id: i64,
    document_id: Option<i64>,
    kind: String,
    title: String,
    content: String,
    created_at: i64,
}

impl From<NoteRecord> for NoteDto {
    fn from(note: NoteRecord) -> Self {
        Self {
            id: note.id,
            document_id: note.document_id.map(DocumentId::get),
            kind: match note.kind {
                NoteKind::Note => "note".to_owned(),
                NoteKind::Quiz => "quiz".to_owned(),
                NoteKind::Report => "report".to_owned(),
                NoteKind::MindMap => "mindmap".to_owned(),
                NoteKind::Podcast => "podcast".to_owned(),
            },
            title: note.title,
            content: note.content,
            created_at: note.created_at,
        }
    }
}

fn app_home(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("impossible de déterminer le dossier de données : {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("impossible de créer le dossier de données : {error}"))?;
    Ok(dir)
}

fn library_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let pointer = app_home(app)?.join("library_dir.txt");
    if let Ok(raw) = fs::read_to_string(&pointer) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed);
            fs::create_dir_all(&dir).map_err(|error| {
                format!("impossible de créer le dossier bibliothèque : {error}")
            })?;
            return Ok(dir);
        }
    }
    app_home(app)
}

fn write_library_dir_pointer(app: &AppHandle, dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|error| format!("impossible de créer le dossier bibliothèque : {error}"))?;
    fs::write(app_home(app)?.join("library_dir.txt"), dir.to_string_lossy().as_bytes())
        .map_err(|error| format!("impossible d'enregistrer l'emplacement : {error}"))
}

fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(library_dir(app)?.join("textocr.db"))
}

fn page_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(library_dir(app)?.join("page_cache"))
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    library_dir(app)
}

fn apply_llm_settings(config: &mut LocalLlmConfig, settings: &HashMap<String, String>) {
    if let Some(url) = settings
        .get("ollama_base_url")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    {
        config.base_url = url.trim_end_matches('/').to_owned();
    }
    if let Some(model) = settings
        .get("embed_model")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    {
        config.embed_model = model.to_owned();
    }
    if let Some(model) = settings
        .get("chat_model")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    {
        config.chat_model = model.to_owned();
    }
}

fn bundled_embedder_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(resource) = app.path().resource_dir() {
        candidates.push(resource.join("models").join(BUNDLED_EMBEDDER_NAME));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("models").join(BUNDLED_EMBEDDER_NAME));
            candidates.push(
                parent
                    .join("resources")
                    .join("models")
                    .join(BUNDLED_EMBEDDER_NAME),
            );
        }
    }
    candidates.push(PathBuf::from("models").join(BUNDLED_EMBEDDER_NAME));
    candidates.into_iter().find(|path| {
        path.join("model.onnx").is_file() && path.join("tokenizer.json").is_file()
    })
}

fn onnx_bundle_path(app: &AppHandle, models_dir: &Path, embed_id: &str) -> PathBuf {
    let folder = embed_id.trim_start_matches("onnx:");
    let custom = models_dir.join(folder);
    if custom.join("model.onnx").is_file() {
        return custom;
    }
    if folder == BUNDLED_EMBEDDER_NAME {
        if let Some(bundled) = bundled_embedder_dir(app) {
            return bundled;
        }
    }
    custom
}

fn models_dir_from(app: &AppHandle, store: &Store) -> PathBuf {
    if let Ok(settings) = store.get_settings() {
        if let Some(dir) = settings
            .get("models_dir")
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
        {
            return PathBuf::from(dir);
        }
    }
    data_dir(app)
        .map(|dir| dir.join("models"))
        .unwrap_or_else(|_| PathBuf::from("models"))
}

static IMPORT_CANCEL: OnceLock<Mutex<Arc<AtomicBool>>> = OnceLock::new();

fn begin_import_cancel() -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    let slot = IMPORT_CANCEL.get_or_init(|| Mutex::new(Arc::clone(&flag)));
    if let Ok(mut guard) = slot.lock() {
        *guard = Arc::clone(&flag);
    }
    flag
}

fn embed_query_vector(
    app: &AppHandle,
    config: &LocalLlmConfig,
    models_dir: &Path,
    query: &str,
) -> Result<Vec<f32>, String> {
    if config.embed_model.starts_with("onnx:") {
        OnnxEmbedder::open(&onnx_bundle_path(app, models_dir, &config.embed_model))
            .map_err(|error| error.to_string())?
            .embed_query(query)
            .map_err(|error| error.to_string())
    } else {
        LocalLlmClient::new(config.clone())
            .embed_query(query)
            .map_err(|error| error.to_string())
    }
}

fn retrieve_passages(
    app: &AppHandle,
    store: &Store,
    doc_ids: &[DocumentId],
    query: &str,
    limit: usize,
) -> Vec<SearchHit> {
    let limit = limit.max(1);
    let models_dir = models_dir_from(app, store);
    let config = llm_config_from_store(store, None);
    if let Ok(vector) = embed_query_vector(app, &config, &models_dir, query) {
        if !vector.is_empty() {
            if let Ok(hits) = store.search_hybrid(doc_ids, query, &vector, limit) {
                if !hits.is_empty() {
                    return hits;
                }
            }
        }
    }
    store.search_bm25(doc_ids, query, limit).unwrap_or_default()
}

fn llm_config_from_store(store: &Store, chat_override: Option<String>) -> LocalLlmConfig {
    let mut config = LocalLlmConfig::default();
    if let Ok(settings) = store.get_settings() {
        apply_llm_settings(&mut config, &settings);
    }
    if let Some(model) = chat_override.filter(|value| !value.trim().is_empty()) {
        config.chat_model = model;
    }
    config
}

fn index_document_embeddings(
    app: &AppHandle,
    store: &mut Store,
    doc_id: DocumentId,
    models_dir: &Path,
) -> Result<usize, String> {
    let config = llm_config_from_store(store, None);
    let is_onnx = config.embed_model.starts_with("onnx:");
    let spec = if is_onnx {
        core_rag::EmbedderSpec::onnx(config.embed_model.clone())
    } else {
        core_rag::EmbedderSpec::ollama(config.embed_model.clone())
    };
    let spec_json = serde_json::to_string(&spec).unwrap_or_else(|_| "{}".to_owned());
    let index_record = store
        .set_active_embedding_spec(&spec_json, "chunk_embeddings")
        .map_err(|error| error.to_string())?;
    let chunks = store
        .document_chunks(doc_id, 500)
        .map_err(|error| error.to_string())?;
    let mut total = 0_usize;
    let batch_size = if is_onnx { 8 } else { 32 };

    let onnx = if is_onnx {
        Some(
            OnnxEmbedder::open(&onnx_bundle_path(app, models_dir, &config.embed_model))
                .map_err(|error| error.to_string())?,
        )
    } else {
        None
    };
    let llm = if is_onnx {
        None
    } else {
        Some(LocalLlmClient::new(config.clone()))
    };

    for batch in chunks.chunks(batch_size) {
        let texts: Vec<&str> = batch.iter().map(|(_, _, text)| text.as_str()).collect();
        let vectors = if let Some(embedder) = onnx.as_ref() {
            embedder
                .embed_documents(&texts)
                .map_err(|error| error.to_string())?
        } else if let Some(client) = llm.as_ref() {
            client
                .embed_documents(&texts)
                .map_err(|error| error.to_string())?
        } else {
            return Err("aucun embedder configuré".to_owned());
        };
        let pairs: Vec<_> = batch
            .iter()
            .zip(vectors)
            .map(|((chunk_id, _, _), vec)| (*chunk_id, vec))
            .collect();
        total += pairs.len();
        store
            .upsert_chunk_embeddings(&config.embed_model, Some(index_record.id), &pairs)
            .map_err(|error| error.to_string())?;
    }

    store
        .set_document_embedding_index(doc_id, index_record.id)
        .map_err(|error| error.to_string())?;

    Ok(total)
}

/// Lists documents already indexed in the application-owned SQLite library.
#[tauri::command]
fn list_library_documents(app: AppHandle) -> Result<Vec<LibraryDocument>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .documents()
        .map_err(|error| error.to_string())
        .map(|documents| {
            documents
                .into_iter()
                .map(|document| LibraryDocument {
                    id: document.id.get(),
                    title: document.title,
                    page_count: document.page_count,
                    icon: document.icon,
                    folder_id: document.folder_id,
                })
                .collect()
        })
}

/// Imports a PDF atomically into the selected workspace (default 1) and indexes its text
/// (and vectors if Ollama or a bundle ONNX is available). Cancellable via [`cancel_import`].
#[tauri::command]
async fn import_pdf(
    app: AppHandle,
    path: String,
    workspace_id: Option<i64>,
    folder_id: Option<i64>,
) -> Result<LibraryDocument, String> {
    let cancel = begin_import_cancel();
    tauri::async_runtime::spawn_blocking(move || {
        let lib_dir = data_dir(&app)?;
        let mut store = Store::open(lib_dir.join("textocr.db")).map_err(|error| error.to_string())?;
        let models_dir = models_dir_from(&app, &store);
        let backend = PdfiumBackend::new();
        let report = ingest_pdf_in_workspace_cancellable(
            &mut store,
            &backend,
            &PathBuf::from(path),
            &lib_dir,
            workspace_id.unwrap_or(1),
            Some(cancel.as_ref()),
        )
        .map_err(|error| error.to_string())?;

        if let Some(folder) = folder_id {
            store
                .set_document_folder(report.document_id, Some(folder))
                .map_err(|error| error.to_string())?;
        }

        let _ = index_document_embeddings(&app, &mut store, report.document_id, &models_dir);

        Ok(LibraryDocument {
            id: report.document_id.get(),
            title: report.title,
            page_count: report.page_count,
            icon: None,
            folder_id,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stops a PDF import in progress (no-op if none is running).
#[tauri::command]
fn cancel_import() -> Result<(), String> {
    if let Some(slot) = IMPORT_CANCEL.get() {
        if let Ok(guard) = slot.lock() {
            guard.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

/// Updates the custom icon or emoji of a notebook in SQLite.
#[tauri::command]
fn set_document_icon(app: AppHandle, document_id: i64, icon: String) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .set_document_icon(DocumentId::new(document_id), &icon)
        .map_err(|error| error.to_string())
}

/// Re-indexes vector embeddings for an already-imported document.
#[tauri::command]
fn reindex_document_vectors(app: AppHandle, document_id: i64) -> Result<usize, String> {
    let mut store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let models_dir = models_dir_from(&app, &store);
    index_document_embeddings(&app, &mut store, DocumentId::new(document_id), &models_dir)
}

/// Renames a document in the local library.
#[tauri::command]
fn rename_document(app: AppHandle, document_id: i64, title: String) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .rename_document(DocumentId::new(document_id), &title)
        .map_err(|error| error.to_string())
}

/// Deletes a document, its indexed data, and its managed PDF copy.
#[tauri::command]
fn delete_document(app: AppHandle, document_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    if let Some(managed_path) = store
        .delete_document(DocumentId::new(document_id))
        .map_err(|error| error.to_string())?
    {
        let _ = fs::remove_file(managed_path);
    }
    Ok(())
}

/// Workspace exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceDto {
    id: i64,
    name: String,
    created_at: i64,
    updated_at: i64,
}

impl From<core_rag::WorkspaceRecord> for WorkspaceDto {
    fn from(record: core_rag::WorkspaceRecord) -> Self {
        Self {
            id: record.id,
            name: record.name,
            created_at: record.created_at,
            updated_at: record.updated_at,
        }
    }
}

/// Lists library workspaces.
#[tauri::command]
fn list_workspaces(app: AppHandle) -> Result<Vec<WorkspaceDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let workspaces = store.workspaces().map_err(|error| error.to_string())?;
    Ok(workspaces.into_iter().map(WorkspaceDto::from).collect())
}

/// Creates a workspace.
#[tauri::command]
fn create_workspace(app: AppHandle, name: String) -> Result<WorkspaceDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store.create_workspace(&name).map_err(|error| error.to_string())?;
    Ok(WorkspaceDto::from(record))
}

/// Renames a workspace.
#[tauri::command]
fn rename_workspace(app: AppHandle, workspace_id: i64, name: String) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store.rename_workspace(workspace_id, &name).map_err(|error| error.to_string())
}

/// Deletes a workspace, its documents, their managed files, and the workspace managed folder.
#[tauri::command]
fn delete_workspace(app: AppHandle, workspace_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let paths = store.delete_workspace(workspace_id).map_err(|error| error.to_string())?;
    for path in paths {
        let _ = fs::remove_file(path);
    }
    let workspace_root = data_dir(&app)?.join("workspaces").join(workspace_id.to_string());
    if workspace_root.exists() {
        let _ = fs::remove_dir_all(workspace_root);
    }
    Ok(())
}

/// Library folder exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FolderDto {
    id: i64,
    workspace_id: i64,
    parent_id: Option<i64>,
    name: String,
    created_at: i64,
}

impl From<FolderRecord> for FolderDto {
    fn from(record: FolderRecord) -> Self {
        Self {
            id: record.id,
            workspace_id: record.workspace_id,
            parent_id: record.parent_id,
            name: record.name,
            created_at: record.created_at,
        }
    }
}

/// Lists folders of a workspace.
#[tauri::command]
fn list_folders(app: AppHandle, workspace_id: i64) -> Result<Vec<FolderDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let folders = store
        .folders(workspace_id)
        .map_err(|error| error.to_string())?;
    Ok(folders.into_iter().map(FolderDto::from).collect())
}

/// Creates a folder in a workspace.
#[tauri::command]
fn create_folder(
    app: AppHandle,
    workspace_id: i64,
    name: String,
    parent_id: Option<i64>,
) -> Result<FolderDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store
        .create_folder(workspace_id, &name, parent_id)
        .map_err(|error| error.to_string())?;
    Ok(FolderDto::from(record))
}

/// Renames a folder.
#[tauri::command]
fn rename_folder(app: AppHandle, folder_id: i64, name: String) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .rename_folder(folder_id, &name)
        .map_err(|error| error.to_string())
}

/// Deletes a folder; documents go back to the workspace root.
#[tauri::command]
fn delete_folder(app: AppHandle, folder_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .delete_folder(folder_id)
        .map_err(|error| error.to_string())
}

/// Moves a document into a folder (`None` = workspace root).
#[tauri::command]
fn set_document_folder(
    app: AppHandle,
    document_id: i64,
    folder_id: Option<i64>,
) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .set_document_folder(DocumentId::new(document_id), folder_id)
        .map_err(|error| error.to_string())
}

/// Nests a folder under another (`None` = workspace root).
#[tauri::command]
fn set_folder_parent(
    app: AppHandle,
    folder_id: i64,
    parent_id: Option<i64>,
) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .set_folder_parent(folder_id, parent_id)
        .map_err(|error| error.to_string())
}

/// Searches passages with hybrid BM25 + embeddings, falling back to BM25 alone.
#[tauri::command]
fn search_document(
    app: AppHandle,
    document_ids: Vec<i64>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHitDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let ids: Vec<DocumentId> = document_ids.into_iter().map(DocumentId::new).collect();
    let hits = retrieve_passages(&app, &store, &ids, &query, limit.unwrap_or(5));
    Ok(hits.into_iter().map(SearchHitDto::from).collect())
}

/// Creates a new discussion session.
#[tauri::command]
fn create_session(
    app: AppHandle,
    document_id: Option<i64>,
    title: String,
) -> Result<SessionDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let session = store
        .create_session(document_id.map(DocumentId::new), &title)
        .map_err(|error| error.to_string())?;
    Ok(SessionDto::from(session))
}

/// Lists discussion sessions, optionally filtered by document.
#[tauri::command]
fn list_sessions(app: AppHandle, document_id: Option<i64>) -> Result<Vec<SessionDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let sessions = store
        .sessions(document_id.map(DocumentId::new))
        .map_err(|error| error.to_string())?;
    Ok(sessions.into_iter().map(SessionDto::from).collect())
}

/// Deletes a discussion session and its messages.
#[tauri::command]
fn delete_session(app: AppHandle, session_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .delete_session(SessionId::new(session_id))
        .map_err(|error| error.to_string())
}

/// Renames a discussion session in SQLite.
#[tauri::command]
fn rename_session(app: AppHandle, session_id: i64, title: String) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .rename_session(SessionId::new(session_id), &title)
        .map_err(|error| error.to_string())
}

/// Returns all messages in a discussion session.
#[tauri::command]
fn get_session_messages(app: AppHandle, session_id: i64) -> Result<Vec<MessageDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let messages = store
        .messages(SessionId::new(session_id))
        .map_err(|error| error.to_string())?;
    Ok(messages.into_iter().map(MessageDto::from).collect())
}

/// Structured frame emitted during `ask_document` so the frontend can render
/// streaming tokens, citations, and terminal states without waiting for the
/// whole answer to be computed.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "payload")]
#[serde(rename_all = "camelCase")]
enum ChatStreamEvent {
    /// First frame: stable IDs of the user and assistant messages.
    Accepted {
        user_message_id: i64,
        assistant_message_id: i64,
    },
    /// One streamed token of the assistant's answer.
    Delta { text: String },
    /// Reasoning or tool step for the expandable thought panel.
    Thought { text: String },
    /// Catalogue of sources that can be cited, sent before the first delta.
    Citations { items: serde_json::Value },
    /// Final answer text (replaces the accumulated deltas).
    Completed { text: String },
    /// Classified error (model unavailable, empty retrieval, etc.).
    Error { kind: String, message: String },
    /// No more frames will follow.
    Done,
}

/// Chaque frame émise porte sa session et son numéro de séquence (1-indexé).
/// `after = 0` rejoue donc toutes les frames d'un run.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatStreamEnvelope {
    session_id: i64,
    seq: u64,
    event: ChatStreamEvent,
}

/// État d'un run de génération.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RunState {
    Running,
    Finished,
    Stopped,
}

/// Un run de génération conservé en mémoire tant qu'il est actif.
/// Les frames sont stockées et numérotées pour permettre la reprise après recharge.
struct Run {
    frames: Vec<(u64, ChatStreamEvent)>,
    state: RunState,
}

/// Registre global des runs en cours (un par session).
static CHAT_RUNS: OnceLock<Mutex<HashMap<i64, Run>>> = OnceLock::new();

/// DTO retourné dès le démarrage d'un run (pas besoin d'attendre la fin).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartRunDto {
    session_id: i64,
    user_message_id: i64,
    assistant_message_id: i64,
}

/// Starts a document-QA run and returns immediately. The stream continues in
/// the background; frames are emitted via the `chat-stream` event and can be
/// replayed with `follow_run`.
#[tauri::command]
async fn ask_document(
    app: AppHandle,
    session_id: i64,
    document_ids: Vec<i64>,
    question: String,
    chat_model: Option<String>,
    effort: Option<String>,
    retry_of: Option<i64>,
) -> Result<StartRunDto, String> {
    let mut store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let sess_id = SessionId::new(session_id);
    let doc_ids: Vec<DocumentId> = document_ids.into_iter().map(DocumentId::new).collect();

    // Refuse si un run est déjà actif pour cette session.
    {
        let registry = CHAT_RUNS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .map_err(|e| format!("registry poisoned: {e}"))?;
        if registry.contains_key(&session_id) {
            return Err("une génération est déjà en cours pour cette session".to_owned());
        }
    }

    // Retry : seul le dernier tour assistant peut être remplacé.
    if let Some(assistant_id) = retry_of {
        let existing = store.messages(sess_id).map_err(|error| error.to_string())?;
        let last_assistant_id = existing.iter().rev().find(|m| m.role == MessageRole::Assistant).map(|m| m.id);
        if last_assistant_id != Some(assistant_id) {
            return Err("seul le dernier tour échoué peut être réessayé".to_owned());
        }
        store.delete_turn(assistant_id).map_err(|error| error.to_string())?;
    }

    // Historique borné par le budget de contexte, avant d'ajouter le tour courant.
    let (prompt_history, new_history_start) =
        build_prompt_history(&store, sess_id).map_err(|error| error.to_string())?;
    store
        .set_history_start(sess_id, new_history_start)
        .map_err(|error| error.to_string())?;

    // Message utilisateur (persistant).
    let user_message_id = store
        .add_message(sess_id, MessageRole::User, &question, &[])
        .map_err(|error| error.to_string())?;

    // Message assistant vide (optimiste, rempli pendant le stream).
    let assistant_message_id = store
        .add_message(sess_id, MessageRole::Assistant, "", &[])
        .map_err(|error| error.to_string())?;

    // Enregistre le run dans le registre.
    {
        let mut registry = CHAT_RUNS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .map_err(|e| format!("registry poisoned: {e}"))?;
        registry.insert(
            session_id,
            Run {
                frames: Vec::new(),
                state: RunState::Running,
            },
        );
    }

    let top_k = match effort.as_deref() {
        Some("Rapide") => 3,
        Some("Approfondi") => 8,
        _ => 5,
    };

    let app_clone = app.clone();
    let question_clone = question.clone();
    tauri::async_runtime::spawn(async move {
        let app_err = app_clone.clone();
        if let Err(err) = run_chat_stream(
            app_clone,
            session_id,
            user_message_id,
            assistant_message_id,
            prompt_history,
            question_clone,
            doc_ids,
            top_k,
            chat_model,
            effort,
        )
        .await
        {
            add_frame(
                &app_err,
                session_id,
                ChatStreamEvent::Error {
                    kind: "run_failed".to_owned(),
                    message: err.to_string(),
                },
            );
            add_frame(&app_err, session_id, ChatStreamEvent::Done);
        }
        CHAT_RUNS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .ok()
            .map(|mut r| r.remove(&session_id));
    });

    Ok(StartRunDto {
        session_id,
        user_message_id,
        assistant_message_id,
    })
}

/// Corps asynchrone d'un run : agent avec outils (search_sources / read_document)
/// et synthèse en stream.
async fn run_chat_stream(
    app: AppHandle,
    session_id: i64,
    user_message_id: i64,
    assistant_message_id: i64,
    prompt_history: Vec<(String, String)>,
    question: String,
    doc_ids: Vec<DocumentId>,
    top_k: usize,
    chat_model: Option<String>,
    _effort: Option<String>,
) -> Result<(), String> {
    let mut store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;

    let config = llm_config_from_store(&store, chat_model);
    let llm = LocalLlmClient::new(config);

    add_frame(
        &app,
        session_id,
        ChatStreamEvent::Accepted {
            user_message_id,
            assistant_message_id,
        },
    );

    let normalized_q = question.trim().to_lowercase();
    let is_small_talk = matches!(
        normalized_q.trim_end_matches(|c: char| !c.is_alphanumeric()),
        "salut"
            | "bonjour"
            | "bonsoir"
            | "coucou"
            | "hello"
            | "hi"
            | "hey"
            | "ca va"
            | "ça va"
            | "salut ca va"
            | "salut ça va"
            | "merci"
            | "ok"
            | "d'accord"
    );

    // Petit volume : si les documents sélectionnés ont au plus 10 chunks au total,
    // on passe directement tout le contenu au modèle en 1 seul appel LLM (sauf small talk).
    let mut small_volume_chunks: Vec<SearchHit> = Vec::new();
    let mut is_small_volume = !doc_ids.is_empty();
    if is_small_volume && !is_small_talk {
        for doc_id in &doc_ids {
            if let Ok(chunks) = store.document_chunks(*doc_id, 11) {
                for (chunk_id, page_no, text) in chunks {
                    small_volume_chunks.push(SearchHit {
                        chunk_id,
                        document_id: *doc_id,
                        page_no,
                        score: 1.0,
                        text,
                    });
                }
            }
            if small_volume_chunks.len() > 10 {
                is_small_volume = false;
                break;
            }
        }
    } else {
        is_small_volume = false;
    }

    let mut collected_hits: Vec<SearchHit> = Vec::new();
    let mut raw_answer = String::new();
    let app_for_stream = app.clone();

    let agent_result = if is_small_volume && !small_volume_chunks.is_empty() {
        collected_hits = small_volume_chunks;
        let items: Vec<serde_json::Value> = collected_hits
            .iter()
            .enumerate()
            .map(|(idx, hit)| {
                serde_json::json!({
                    "chunkId": hit.chunk_id.get(),
                    "documentId": Some(hit.document_id.get()),
                    "pageNo": hit.page_no.get(),
                    "rank": idx + 1,
                    "score": hit.score,
                })
            })
            .collect();
        add_frame(
            &app_for_stream,
            session_id,
            ChatStreamEvent::Citations {
                items: serde_json::json!(items),
            },
        );
        add_frame(
            &app_for_stream,
            session_id,
            ChatStreamEvent::Thought {
                text: "Lecture des extraits du document.\n".to_owned(),
            },
        );
        llm.synthesize_answer_stream(
            &question,
            &collected_hits,
            &prompt_history,
            |token| {
                if is_run_stopped(session_id) {
                    return false;
                }
                add_frame(
                    &app_for_stream,
                    session_id,
                    ChatStreamEvent::Delta {
                        text: token.to_owned(),
                    },
                );
                raw_answer.push_str(token);
                true
            },
            |thought| {
                if is_run_stopped(session_id) {
                    return false;
                }
                add_frame(
                    &app_for_stream,
                    session_id,
                    ChatStreamEvent::Thought {
                        text: thought.to_owned(),
                    },
                );
                true
            },
        )
    } else {
        llm.synthesize_with_tools_stream(
            &question,
            &prompt_history,
            |token| {
                if is_run_stopped(session_id) {
                    return false;
                }
                add_frame(
                    &app_for_stream,
                    session_id,
                    ChatStreamEvent::Delta {
                        text: token.to_owned(),
                    },
                );
                raw_answer.push_str(token);
                true
            },
            |thought| {
                if is_run_stopped(session_id) {
                    return false;
                }
                add_frame(
                    &app_for_stream,
                    session_id,
                    ChatStreamEvent::Thought {
                        text: thought.to_owned(),
                    },
                );
                true
            },
            |tool_name, args| {
                let mut batch: Vec<SearchHit> = Vec::new();
                match tool_name {
                    "search_sources" => {
                        let query = args
                            .get("query")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(question.as_str());
                        add_frame(
                            &app_for_stream,
                            session_id,
                            ChatStreamEvent::Thought {
                                text: format!("Recherche dans les sources : {query}\n"),
                            },
                        );
                        let candidates = retrieve_passages(&app_for_stream, &store, &doc_ids, query, 24);
                        if !candidates.is_empty() {
                            batch = rerank_hits(query, candidates, top_k);
                        }
                        // Évite un 2e aller-retour LLM si BM25 ne trouve rien : on lit directement le début.
                        if batch.is_empty() {
                            let limit = top_k.min(3);
                            for doc_id in &doc_ids {
                                if let Ok(chunks) = store.document_chunks(*doc_id, limit) {
                                    for (chunk_id, page_no, text) in chunks {
                                        batch.push(SearchHit {
                                            chunk_id,
                                            document_id: *doc_id,
                                            page_no,
                                            score: 0.0,
                                            text,
                                        });
                                    }
                                }
                                if batch.len() >= limit {
                                    batch.truncate(limit);
                                    break;
                                }
                            }
                        }
                    }
                    "read_document" => {
                        add_frame(
                            &app_for_stream,
                            session_id,
                            ChatStreamEvent::Thought {
                                text: "Lecture des passages du document.\n".to_owned(),
                            },
                        );
                        let limit = args
                            .get("limit")
                            .and_then(|v| v.as_u64())
                            .map(|n| usize::try_from(n).unwrap_or(3).clamp(1, 5))
                            .unwrap_or(3);
                        for doc_id in &doc_ids {
                            if let Ok(chunks) = store.document_chunks(*doc_id, limit) {
                                for (chunk_id, page_no, text) in chunks {
                                    batch.push(SearchHit {
                                        chunk_id,
                                        document_id: *doc_id,
                                        page_no,
                                        score: 0.0,
                                        text,
                                    });
                                }
                            }
                            if batch.len() >= limit {
                                batch.truncate(limit);
                                break;
                            }
                        }
                    }
                    other => {
                        return Ok(format!("Outil inconnu : {other}"));
                    }
                }

                if batch.is_empty() {
                    return Ok("Aucun passage disponible dans les sources sélectionnées.".to_owned());
                }

                let mut formatted = String::new();
                for hit in batch {
                    if let Some(existing_pos) = collected_hits
                        .iter()
                        .position(|h| h.chunk_id == hit.chunk_id)
                    {
                        let idx = existing_pos + 1;
                        formatted.push_str(&format!(
                            "[{idx}] [Page {}]\n{}\n\n",
                            hit.page_no.get(),
                            hit.text
                        ));
                    } else {
                        collected_hits.push(hit.clone());
                        let idx = collected_hits.len();
                        formatted.push_str(&format!(
                            "[{idx}] [Page {}]\n{}\n\n",
                            hit.page_no.get(),
                            hit.text
                        ));
                    }
                }

                let items: Vec<serde_json::Value> = collected_hits
                    .iter()
                    .enumerate()
                    .map(|(idx, hit)| {
                        serde_json::json!({
                            "chunkId": hit.chunk_id.get(),
                            "documentId": Some(hit.document_id.get()),
                            "pageNo": hit.page_no.get(),
                            "rank": idx + 1,
                            "score": hit.score,
                        })
                    })
                    .collect();
                add_frame(
                    &app_for_stream,
                    session_id,
                    ChatStreamEvent::Citations {
                        items: serde_json::json!(items),
                    },
                );

                Ok(formatted)
            },
        )
    };

    let hits = collected_hits;
    let citations: Vec<CitationRecord> = hits
        .iter()
        .enumerate()
        .map(|(idx, hit)| CitationRecord {
            chunk_id: hit.chunk_id,
            document_id: Some(hit.document_id),
            page_no: hit.page_no,
            rank: u32::try_from(idx + 1).unwrap_or(u32::MAX),
            score: hit.score,
        })
        .collect();

    let final_answer = match agent_result {
        Ok(synthesized) => synthesized,
        Err(err) => {
            let detail = format!("Modèle local indisponible ({err}) — passages bruts retrouvés :");
            add_frame(
                &app,
                session_id,
                ChatStreamEvent::Error {
                    kind: "model_unavailable".to_owned(),
                    message: detail.clone(),
                },
            );
            let mut lines = vec![format!("({detail})")];
            for hit in &hits {
                lines.push(format!("\n[Page {}] {}", hit.page_no.get(), hit.text));
            }
            lines.join("\n")
        }
    };

    // [n] (numéro d'extrait) -> [citation:<chunk_id>] cliquable côté UI.
    let final_answer = resolve_citations(&final_answer, &hits);
    store
        .update_message(assistant_message_id, &final_answer, &citations)
        .map_err(|error| error.to_string())?;

    add_frame(
        &app,
        session_id,
        ChatStreamEvent::Completed {
            text: final_answer.clone(),
        },
    );
    add_frame(&app, session_id, ChatStreamEvent::Done);

    Ok(())
}

/// Ajoute une frame au registre et l'émet via l'event Tauri.
fn add_frame(app: &AppHandle, session_id: i64, event: ChatStreamEvent) {
    let mut seq = 0_u64;
    if let Ok(mut registry) = CHAT_RUNS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
    {
        if let Some(run) = registry.get_mut(&session_id) {
            seq = run.frames.len() as u64 + 1;
            run.frames.push((seq, event.clone()));
            if matches!(event, ChatStreamEvent::Done) {
                run.state = RunState::Finished;
            }
        }
    }
    let _ = app.emit(
        "chat-stream",
        ChatStreamEnvelope {
            session_id,
            seq,
            event,
        },
    );
}

fn is_run_stopped(session_id: i64) -> bool {
    CHAT_RUNS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map(|registry| {
            registry
                .get(&session_id)
                .is_some_and(|run| run.state == RunState::Stopped)
        })
        .unwrap_or(false)
}

/// Remplace les références `[n]` (numéros d'extraits, 1-indexés) du texte généré
/// par des jetons `[citation:<chunk_id>]` exploitables par l'UI.
/// Les références hors catalogue sont supprimées.
fn resolve_citations(text: &str, hits: &[SearchHit]) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0_usize;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > i + 1 && j < bytes.len() && bytes[j] == b']' {
                if let Ok(n) = text[i + 1..j].parse::<usize>() {
                    if n >= 1 && n <= hits.len() {
                        out.push_str(&format!("[citation:{}]", hits[n - 1].chunk_id.get()));
                    }
                    i = j + 1;
                    continue;
                }
            }
        }
        let ch_len = text[i..].chars().next().map_or(1, char::len_utf8);
        out.push_str(&text[i..i + ch_len]);
        i += ch_len;
    }
    out
}

/// Historique à joindre au prompt : depuis `history_start_message_id` si défini,
/// sans les tours restés sans réponse, coupé par échanges entiers au budget de contexte.
/// Retourne aussi le nouveau point de départ à persister.
fn build_prompt_history(
    store: &Store,
    sess_id: SessionId,
) -> Result<(Vec<(String, String)>, Option<i64>), core_rag::CoreError> {
    const HISTORY_BUDGET_TOKENS: usize = 2_000;
    let session = store.session(sess_id)?;
    let start_id = session.and_then(|s| s.history_start_message_id);
    let all = store.messages(sess_id)?;

    // Tours répondus uniquement : un assistant vide retire aussi sa question.
    let mut answered: Vec<core_rag::MessageRecord> = Vec::new();
    for msg in all {
        if start_id.is_some_and(|start| msg.id < start) {
            continue;
        }
        if msg.role == MessageRole::Assistant && msg.content.trim().is_empty() {
            if matches!(answered.last().map(|m| &m.role), Some(MessageRole::User)) {
                answered.pop();
            }
            continue;
        }
        answered.push(msg);
    }

    let cost = |content: &str| content.len().div_ceil(4);
    let total: usize = answered.iter().map(|m| cost(&m.content)).sum();
    let kept: Vec<core_rag::MessageRecord> = if total <= HISTORY_BUDGET_TOKENS {
        answered
    } else {
        let room = HISTORY_BUDGET_TOKENS * 9 / 10;
        let mut acc = 0_usize;
        let mut keep = 0_usize;
        for msg in answered.iter().rev() {
            let c = cost(&msg.content);
            if acc + c > room {
                break;
            }
            acc += c;
            keep += 1;
        }
        let mut suffix: Vec<core_rag::MessageRecord> =
            answered.split_off(answered.len().saturating_sub(keep));
        // Un échange commence toujours par une question.
        while matches!(suffix.first().map(|m| &m.role), Some(MessageRole::Assistant)) {
            suffix.remove(0);
        }
        suffix
    };

    let new_start = if total > HISTORY_BUDGET_TOKENS {
        kept.first().map(|m| m.id).or(start_id)
    } else {
        start_id
    };
    let history = kept
        .into_iter()
        .map(|m| {
            let role = match m.role {
                MessageRole::User => "user",
                MessageRole::Assistant => "assistant",
            }
            .to_owned();
            (role, m.content)
        })
        .collect();
    Ok((history, new_start))
}

/// Renders a PDF page as a base64 PNG data URL for source preview.
#[tauri::command]
fn render_document_page(
    app: AppHandle,
    document_id: i64,
    page_no: u32,
    width: Option<u32>,
) -> Result<String, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let doc = store
        .document(DocumentId::new(document_id))
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "document introuvable".to_owned())?;
    let page = PageNumber::new(page_no).map_err(|error| error.to_string())?;
    let width = width.unwrap_or(900);
    let cache_dir = page_cache_dir(&app)?;
    let cache_file = cache_dir.join(format!("{document_id}_{page_no}_{width}.png"));
    if let Ok(png) = fs::read(&cache_file) {
        return Ok(format!("data:image/png;base64,{}", BASE64_STANDARD.encode(png)));
    }
    let backend = PdfiumBackend::new();
    let png = backend
        .render_page(&PathBuf::from(doc.managed_path), page, width)
        .map_err(|error| error.to_string())?;
    if fs::create_dir_all(&cache_dir).is_ok() {
        let _ = fs::write(&cache_file, &png);
    }

    Ok(format!("data:image/png;base64,{}", BASE64_STANDARD.encode(png)))
}

/// Onboarding status exposed to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OnboardingStatus {
    completed: bool,
}

/// Whether first-run setup already finished (persisted in the settings table).
#[tauri::command]
fn get_onboarding_status(app: AppHandle) -> Result<OnboardingStatus, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let settings = store.get_settings().map_err(|error| error.to_string())?;
    Ok(OnboardingStatus {
        completed: settings.get("onboarding_completed").is_some_and(|v| v == "true"),
    })
}

/// Marks onboarding complete and fixes the embedding model chosen there (if any).
#[tauri::command]
fn complete_onboarding(
    app: AppHandle,
    embedding_model: Option<String>,
) -> Result<OnboardingStatus, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .set_setting("onboarding_completed", "true")
        .map_err(|error| error.to_string())?;
    if let Some(model) = embedding_model.filter(|value| !value.trim().is_empty()) {
        store
            .set_setting("embed_model", model.trim())
            .map_err(|error| error.to_string())?;
    }
    Ok(OnboardingStatus { completed: true })
}

/// One Studio format in the catalogue, with its local availability.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioFormatDto {
    key: String,
    label: String,
    requires_model_types: Vec<String>,
    available: bool,
    unavailable_reason: Option<String>,
}

fn text_format(key: &str, label: &str) -> StudioFormatDto {
    StudioFormatDto {
        key: key.to_owned(),
        label: label.to_owned(),
        requires_model_types: vec!["text_gen".to_owned()],
        available: true,
        unavailable_reason: None,
    }
}

/// The Studio catalogue. Formats needing a local image model, or the Slides
/// converter, are listed but marked unavailable instead of being simulated.
fn studio_catalog() -> Vec<StudioFormatDto> {
    vec![
        text_format("summary", "Markdown"),
        text_format("docx", "Word"),
        StudioFormatDto {
            key: "pptx".to_owned(),
            label: "Slides".to_owned(),
            requires_model_types: vec!["text_gen".to_owned()],
            available: false,
            unavailable_reason: Some("Générateur Slides non installé".to_owned()),
        },
        text_format("xlsx", "Spreadsheet"),
        text_format("html", "Web page"),
        text_format("pdf", "PDF"),
        text_format("mindmap", "Mind map"),
        text_format("flashcards", "Flashcards"),
        text_format("quiz", "Quiz"),
        StudioFormatDto {
            key: "podcast".to_owned(),
            label: "Podcast".to_owned(),
            requires_model_types: vec!["text_gen".to_owned()],
            available: true,
            unavailable_reason: None,
        },
        StudioFormatDto {
            key: "image".to_owned(),
            label: "Image".to_owned(),
            requires_model_types: vec!["text_gen".to_owned(), "image_gen".to_owned()],
            available: false,
            unavailable_reason: Some("Modèle d'image local non configuré".to_owned()),
        },
        StudioFormatDto {
            key: "infographic".to_owned(),
            label: "Infographic".to_owned(),
            requires_model_types: vec!["text_gen".to_owned(), "image_gen".to_owned()],
            available: false,
            unavailable_reason: Some("Modèle d'image local non configuré".to_owned()),
        },
        StudioFormatDto {
            key: "comic".to_owned(),
            label: "Comic".to_owned(),
            requires_model_types: vec!["text_gen".to_owned(), "image_gen".to_owned()],
            available: false,
            unavailable_reason: Some("Modèle d'image local non configuré".to_owned()),
        },
    ]
}

/// Lists the Studio format catalogue for the current local setup.
#[tauri::command]
fn list_studio_formats() -> Vec<StudioFormatDto> {
    studio_catalog()
}

fn primary_spec(format: &str) -> (&'static str, &'static str) {
    match format {
        "docx" => ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xlsx" => ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "pptx" => ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "pdf" => ("pdf", "application/pdf"),
        "html" => ("html", "text/html"),
        "summary" => ("md", "text/markdown"),
        _ => ("json", "application/json"),
    }
}

fn artifacts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("artifacts");
    fs::create_dir_all(&dir)
        .map_err(|error| format!("impossible de créer le dossier des artefacts : {error}"))?;
    Ok(dir)
}

/// One stored file belonging to an artifact.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactFileDto {
    role: String,
    mime_type: String,
    size_bytes: u64,
    filename: String,
}

/// Artifact exposed to the React interface, with its on-disk files.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactDto {
    id: i64,
    document_id: Option<i64>,
    format: String,
    status: String,
    title: String,
    content: String,
    generation: i64,
    metadata: String,
    error_message: Option<String>,
    created_at: i64,
    updated_at: i64,
    files: Vec<ArtifactFileDto>,
}

fn mime_for_filename(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pdf" => "application/pdf",
        "html" => "text/html",
        "md" => "text/markdown",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn artifact_dto(app: &AppHandle, record: &core_rag::ArtifactRecord) -> ArtifactDto {
    let dir = artifacts_dir(app)
        .unwrap_or_else(|_| PathBuf::from("artifacts"))
        .join(record.id.to_string());
    let mut files = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            if name.starts_with("primary.") {
                files.push(ArtifactFileDto {
                    role: "primary".to_owned(),
                    mime_type: mime_for_filename(&name).to_owned(),
                    size_bytes: meta.len(),
                    filename: name,
                });
            } else if name == "preview.html" {
                files.push(ArtifactFileDto {
                    role: "preview".to_owned(),
                    mime_type: "text/html".to_owned(),
                    size_bytes: meta.len(),
                    filename: name,
                });
            }
        }
    }
    ArtifactDto {
        id: record.id,
        document_id: record.document_id.map(DocumentId::get),
        format: record.format.clone(),
        status: record.status.as_str().to_owned(),
        title: record.title.clone(),
        content: record.content.clone(),
        generation: record.generation,
        metadata: record.metadata.clone(),
        error_message: record.error_message.clone(),
        created_at: record.created_at,
        updated_at: record.updated_at,
        files,
    }
}

/// Creates a Studio job in `pending` state and starts its generation in background.
#[tauri::command]
async fn create_studio_job(
    app: AppHandle,
    document_ids: Vec<i64>,
    format: String,
    prompt: Option<String>,
    options: Option<serde_json::Value>,
    chat_model: Option<String>,
) -> Result<ArtifactDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    if document_ids.is_empty() {
        return Err("sélectionnez au moins une source".to_owned());
    }
    let entry = studio_catalog()
        .into_iter()
        .find(|entry| entry.key == format)
        .ok_or_else(|| format!("format Studio inconnu : {format}"))?;
    if !entry.available {
        return Err(entry
            .unavailable_reason
            .unwrap_or_else(|| "format indisponible".to_owned()));
    }
    let metadata = serde_json::json!({
        "sourceDocumentIds": document_ids,
        "prompt": prompt.clone().unwrap_or_default(),
        "options": options.unwrap_or(serde_json::Value::Null),
        "model": chat_model.clone().unwrap_or_default(),
    })
    .to_string();
    let record = store
        .create_artifact(
            document_ids.first().copied().map(DocumentId::new),
            &entry.key,
            &entry.label,
            &metadata,
        )
        .map_err(|error| error.to_string())?;
    let dto = artifact_dto(&app, &record);
    spawn_studio_job(app, record.id, document_ids, format, prompt, chat_model);
    Ok(dto)
}

/// Lists Studio artifacts, newest first.
#[tauri::command]
fn list_artifacts(
    app: AppHandle,
    document_id: Option<i64>,
) -> Result<Vec<ArtifactDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let records = store
        .artifacts(document_id.map(DocumentId::new))
        .map_err(|error| error.to_string())?;
    Ok(records.iter().map(|r| artifact_dto(&app, r)).collect())
}

/// Deletes an artifact and its stored files.
#[tauri::command]
fn delete_artifact(app: AppHandle, artifact_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store
        .delete_artifact(artifact_id)
        .map_err(|error| error.to_string())?;
    let dir = artifacts_dir(&app)?.join(artifact_id.to_string());
    let _ = fs::remove_dir_all(dir);
    Ok(())
}

/// Marks an artifact cancelled; a running job stops before writing its result.
#[tauri::command]
fn cancel_artifact(app: AppHandle, artifact_id: i64) -> Result<ArtifactDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store
        .artifact(artifact_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "artefact introuvable".to_owned())?;
    if !matches!(
        record.status,
        core_rag::ArtifactStatus::Pending | core_rag::ArtifactStatus::Processing
    ) {
        return Err("rien n'est en cours pour cet artefact".to_owned());
    }
    store
        .update_artifact(
            artifact_id,
            core_rag::ArtifactStatus::Cancelled,
            None,
            None,
        )
        .map_err(|error| error.to_string())?;
    let record = store
        .artifact(artifact_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "artefact introuvable".to_owned())?;
    Ok(artifact_dto(&app, &record))
}

/// Re-runs an artifact's job (new generation) from its stored sources/prompt.
#[tauri::command]
async fn regenerate_artifact(app: AppHandle, artifact_id: i64) -> Result<ArtifactDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store
        .artifact(artifact_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "artefact introuvable".to_owned())?;
    if matches!(
        record.status,
        core_rag::ArtifactStatus::Pending | core_rag::ArtifactStatus::Processing
    ) {
        return Err("artefact déjà en cours de génération".to_owned());
    }
    let meta: serde_json::Value = serde_json::from_str(&record.metadata).unwrap_or_default();
    let document_ids: Vec<i64> = meta
        .get("sourceDocumentIds")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_i64)
                .collect()
        })
        .unwrap_or_default();
    let prompt = meta
        .get("prompt")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let chat_model = meta
        .get("model")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned);
    let format = record.format.clone();
    let record = store
        .regenerate_artifact(artifact_id)
        .map_err(|error| error.to_string())?;
    let dto = artifact_dto(&app, &record);
    spawn_studio_job(app, artifact_id, document_ids, format, prompt, chat_model);
    Ok(dto)
}

/// File content (base64) of an artifact's primary or preview role.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactFileContentDto {
    mime_type: String,
    filename: String,
    base64: String,
}

/// Reads an artifact file for download in the UI.
#[tauri::command]
fn read_artifact_file(
    app: AppHandle,
    artifact_id: i64,
    role: String,
) -> Result<ArtifactFileContentDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store
        .artifact(artifact_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "artefact introuvable".to_owned())?;
    let (ext, mime) = primary_spec(&record.format);
    let (path, filename, mime_type) = if role == "preview" {
        (
            artifacts_dir(&app)?.join(artifact_id.to_string()).join("preview.html"),
            "preview.html".to_owned(),
            "text/html".to_owned(),
        )
    } else {
        (
            artifacts_dir(&app)?
                .join(artifact_id.to_string())
                .join(format!("primary.{ext}")),
            format!("{}-v{}.{}", record.format, record.generation, ext),
            mime.to_owned(),
        )
    };
    let bytes = fs::read(&path).map_err(|error| format!("fichier introuvable : {error}"))?;
    Ok(ArtifactFileContentDto {
        mime_type,
        filename,
        base64: BASE64_STANDARD.encode(bytes),
    })
}

/// One chunk with its document/page, for the citation panel.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CitationChunkDto {
    chunk_id: i64,
    document_id: i64,
    page_no: u32,
    text: String,
}

/// Fetches a cited chunk's text and page.
#[tauri::command]
fn get_citation_chunk(app: AppHandle, chunk_id: i64) -> Result<CitationChunkDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let (id, doc_id, page_no, text) = store
        .chunk(core_rag::ChunkId::new(chunk_id))
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "chunk introuvable".to_owned())?;
    Ok(CitationChunkDto {
        chunk_id: id.get(),
        document_id: doc_id.get(),
        page_no: page_no.get(),
        text,
    })
}

fn spawn_studio_job(
    app: AppHandle,
    artifact_id: i64,
    document_ids: Vec<i64>,
    format: String,
    prompt: Option<String>,
    chat_model: Option<String>,
) {
    tauri::async_runtime::spawn(async move {
        let _ = run_studio_job(app.clone(), artifact_id, document_ids, format, prompt, chat_model).await;
        let _ = app.emit(
            "studio-artifact-updated",
            serde_json::json!({ "artifactId": artifact_id }),
        );
    });
}

/// Background generation for one Studio job: collect chunks, call the LLM,
/// write primary/preview files, then settle the artifact status.
async fn run_studio_job(
    app: AppHandle,
    artifact_id: i64,
    document_ids: Vec<i64>,
    format: String,
    prompt: Option<String>,
    chat_model: Option<String>,
) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let record = store
        .artifact(artifact_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "artefact introuvable".to_owned())?;
    if record.status == core_rag::ArtifactStatus::Cancelled {
        return Ok(());
    }
    store
        .update_artifact(
            artifact_id,
            core_rag::ArtifactStatus::Processing,
            None,
            None,
        )
        .map_err(|error| error.to_string())?;

    let result = generate_artifact_content(&store, &app, &document_ids, &format, prompt.as_deref(), chat_model.clone());
    match result {
        Ok((content, title)) => {
            let current = store
                .artifact(artifact_id)
                .map_err(|error| error.to_string())?;
            if current.is_some_and(|r| r.status == core_rag::ArtifactStatus::Cancelled) {
                return Ok(());
            }
            write_artifact_files(&app, artifact_id, &format, &content)?;
            store
                .update_artifact(
                    artifact_id,
                    core_rag::ArtifactStatus::Ready,
                    Some(&content),
                    None,
                )
                .map_err(|error| error.to_string())?;
            let _ = title;
            Ok(())
        }
        Err(message) => {
            let current = store
                .artifact(artifact_id)
                .map_err(|error| error.to_string())?;
            if current.is_some_and(|r| r.status == core_rag::ArtifactStatus::Cancelled) {
                return Ok(());
            }
            store
                .update_artifact(
                    artifact_id,
                    core_rag::ArtifactStatus::Failed,
                    None,
                    Some(&message),
                )
                .map_err(|error| error.to_string())?;
            Ok(())
        }
    }
}

/// Collects source chunks and asks the local model for the artifact content.
fn generate_artifact_content(
    store: &Store,
    app: &AppHandle,
    document_ids: &[i64],
    format: &str,
    prompt: Option<&str>,
    chat_model: Option<String>,
) -> Result<(String, String), String> {
    let kind = match format {
        "summary" => StudioKind::Summary,
        "docx" => StudioKind::Docx,
        "xlsx" => StudioKind::Xlsx,
        "html" => StudioKind::Html,
        "pdf" => StudioKind::Pdf,
        "mindmap" => StudioKind::MindMap,
        "flashcards" => StudioKind::Flashcards,
        "quiz" => StudioKind::Quiz,
        "podcast" => StudioKind::Podcast,
        other => return Err(format!("format Studio inconnu : {other}")),
    };
    let mut page_chunks: Vec<(PageNumber, String)> = Vec::new();
    let mut titles = Vec::new();
    let per_doc = (16 / document_ids.len().max(1)).max(2);
    for raw_id in document_ids {
        let doc_id = DocumentId::new(*raw_id);
        if let Some(doc) = store.document(doc_id).map_err(|error| error.to_string())? {
            titles.push(doc.title.clone());
        }
        let chunks = store
            .document_chunks(doc_id, per_doc)
            .map_err(|error| error.to_string())?;
        page_chunks.extend(chunks.into_iter().map(|(_, page_no, text)| (page_no, text)));
    }
    if page_chunks.is_empty() {
        return Err("aucun passage exploitable dans les sources sélectionnées".to_owned());
    }
    let combined_title = if titles.is_empty() {
        "Sources sélectionnées".to_owned()
    } else {
        titles.join(" + ")
    };
    let config = llm_config_from_store(store, chat_model);
    let content = LocalLlmClient::new(config)
        .generate_studio_with_prompt(kind, &combined_title, &page_chunks, prompt)
        .map_err(|error| error.to_string())?;
    let _ = app;
    Ok((content, combined_title))
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Minimal ZIP writer (stored entries, no compression) for OOXML packages.
fn zip_store(parts: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in parts {
        let crc = crc32(data);
        let offset = out.len() as u32;
        out.extend_from_slice(b"PK\x03\x04");
        out.extend_from_slice(&16_u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0_u16.to_le_bytes()); // flags
        out.extend_from_slice(&0_u16.to_le_bytes()); // method = stored
        out.extend_from_slice(&0_u16.to_le_bytes()); // time
        out.extend_from_slice(&0_u16.to_le_bytes()); // date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes()); // extra
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);

        central.extend_from_slice(b"PK\x01\x02");
        central.extend_from_slice(&20_u16.to_le_bytes()); // version made by
        central.extend_from_slice(&16_u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0_u16.to_le_bytes());
        central.extend_from_slice(&0_u16.to_le_bytes());
        central.extend_from_slice(&0_u16.to_le_bytes());
        central.extend_from_slice(&0_u16.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&0_u16.to_le_bytes()); // extra
        central.extend_from_slice(&0_u16.to_le_bytes()); // comment
        central.extend_from_slice(&0_u16.to_le_bytes()); // disk
        central.extend_from_slice(&0_u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0_u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let central_offset = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(b"PK\x05\x06");
    out.extend_from_slice(&0_u16.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out.extend_from_slice(&(parts.len() as u16).to_le_bytes());
    out.extend_from_slice(&(parts.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out
}

fn plain_lines(content: &str) -> Vec<String> {
    content
        .lines()
        .map(|line| {
            let trimmed = line.trim();
            trimmed
                .trim_start_matches('#')
                .trim_start_matches("- ")
                .trim_start_matches("* ")
                .trim()
                .to_owned()
        })
        .filter(|line| !line.is_empty())
        .collect()
}

fn docx_paragraph(style: Option<&str>, text: &str) -> String {
    let props = style.map_or_else(String::new, |id| {
        format!("<w:pPr><w:pStyle w:val=\"{id}\"/></w:pPr>")
    });
    format!(
        "<w:p>{props}<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
        xml_escape(text)
    )
}

fn markdown_to_docx_paragraphs(content: &str) -> String {
    let mut paragraphs = String::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("### ") {
            paragraphs.push_str(&docx_paragraph(Some("Heading3"), rest.trim()));
        } else if let Some(rest) = line.strip_prefix("## ") {
            paragraphs.push_str(&docx_paragraph(Some("Heading2"), rest.trim()));
        } else if let Some(rest) = line.strip_prefix("# ") {
            paragraphs.push_str(&docx_paragraph(Some("Heading1"), rest.trim()));
        } else if let Some(rest) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) {
            paragraphs.push_str(&docx_paragraph(None, &format!("• {rest}")));
        } else {
            paragraphs.push_str(&docx_paragraph(None, line.trim_start_matches('#').trim()));
        }
    }
    if paragraphs.is_empty() {
        paragraphs.push_str(&docx_paragraph(None, ""));
    }
    paragraphs
}

/// Builds a `.docx` from Markdown (headings and lists), in the same spirit as SurfSense's markdown path.
fn make_docx(content: &str) -> Vec<u8> {
    let paragraphs = markdown_to_docx_paragraphs(content);
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         <w:body>{paragraphs}</w:body></w:document>"
    );
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
        <w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:rPr><w:sz w:val=\"22\"/><w:szCs w:val=\"22\"/></w:rPr></w:style>\
        <w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:outlineLvl w:val=\"0\"/><w:spacing w:before=\"240\" w:after=\"120\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/><w:color w:val=\"3B5249\"/></w:rPr></w:style>\
        <w:style w:type=\"paragraph\" w:styleId=\"Heading2\"><w:name w:val=\"heading 2\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:outlineLvl w:val=\"1\"/><w:spacing w:before=\"200\" w:after=\"80\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"26\"/><w:szCs w:val=\"26\"/><w:color w:val=\"3B5249\"/></w:rPr></w:style>\
        <w:style w:type=\"paragraph\" w:styleId=\"Heading3\"><w:name w:val=\"heading 3\"/><w:basedOn w:val=\"Normal\"/><w:pPr><w:outlineLvl w:val=\"2\"/><w:spacing w:before=\"160\" w:after=\"80\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"24\"/><w:szCs w:val=\"24\"/><w:color w:val=\"5C6E66\"/></w:rPr></w:style>\
        </w:styles>";
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
        <Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>\
        <Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>\
        </Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>\
        </Relationships>";
    let document_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>\
        </Relationships>";
    zip_store(&[
        ("[Content_Types].xml", content_types.as_bytes().to_vec()),
        ("_rels/.rels", rels.as_bytes().to_vec()),
        ("word/document.xml", document.into_bytes()),
        ("word/styles.xml", styles.as_bytes().to_vec()),
        ("word/_rels/document.xml.rels", document_rels.as_bytes().to_vec()),
    ])
}

/// Builds a minimal valid `.xlsx` (one inline-string column per table cell) from lines.
fn make_xlsx(content: &str) -> Vec<u8> {
    let mut rows = String::new();
    for (index, line) in plain_lines(content).iter().enumerate() {
        let cells: Vec<String> = if line.contains('|') {
            line.split('|')
                .map(str::trim)
                .filter(|cell| !cell.is_empty() && !cell.chars().all(|c| c == '-'))
                .map(ToOwned::to_owned)
                .collect()
        } else {
            vec![line.clone()]
        };
        let mut row = format!("<row r=\"{}\">", index + 1);
        for (col, cell) in cells.iter().enumerate() {
            let col_name = (b'A' + (col as u8).min(25)) as char;
            row.push_str(&format!(
                "<c r=\"{col_name}{}\" t=\"inlineStr\"><is><t>{}</t></is></c>",
                index + 1,
                xml_escape(cell)
            ));
        }
        row.push_str("</row>");
        rows.push_str(&row);
    }
    let sheet = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">\
         <sheetData>{rows}</sheetData></worksheet>"
    );
    let workbook = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" \
        xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
        <sheets><sheet name=\"Synthèse\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>";
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
        <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
        <Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>\
        </Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>\
        </Relationships>";
    let workbook_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/>\
        </Relationships>";
    zip_store(&[
        ("[Content_Types].xml", content_types.as_bytes().to_vec()),
        ("_rels/.rels", rels.as_bytes().to_vec()),
        ("xl/workbook.xml", workbook.as_bytes().to_vec()),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_bytes().to_vec()),
        ("xl/worksheets/sheet1.xml", sheet.into_bytes()),
    ])
}

fn pdf_escape(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() => out.push(c),
            'à' => out.push_str("\\340"),
            'á' => out.push_str("\\341"),
            'â' => out.push_str("\\342"),
            'ä' => out.push_str("\\344"),
            'ç' => out.push_str("\\347"),
            'è' => out.push_str("\\350"),
            'é' => out.push_str("\\351"),
            'ê' => out.push_str("\\352"),
            'ë' => out.push_str("\\353"),
            'î' => out.push_str("\\356"),
            'ï' => out.push_str("\\357"),
            'ô' => out.push_str("\\364"),
            'ö' => out.push_str("\\366"),
            'ù' => out.push_str("\\371"),
            'û' => out.push_str("\\373"),
            'ü' => out.push_str("\\374"),
            'œ' => out.push_str("oe"),
            'Œ' => out.push_str("OE"),
            'À' => out.push_str("\\300"),
            'É' => out.push_str("\\311"),
            'È' => out.push_str("\\310"),
            'Ê' => out.push_str("\\312"),
            'Ç' => out.push_str("\\307"),
            _ => out.push('?'),
        }
    }
    out
}

fn wrap_pdf_line(line: &str, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut rest = line;
    while !rest.is_empty() {
        let take = rest.char_indices().nth(width).map_or(rest.len(), |(idx, _)| idx);
        let (head, tail) = rest.split_at(take.max(1).min(rest.len()));
        lines.push(head.to_owned());
        rest = tail;
    }
    lines
}

/// Builds a simple A4 PDF from Markdown-ish text (headings slightly larger).
fn make_pdf(content: &str) -> Vec<u8> {
    let mut lines: Vec<(bool, String)> = Vec::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let (heading, text) = if let Some(rest) = line.strip_prefix("### ") {
            (true, rest.trim().to_owned())
        } else if let Some(rest) = line.strip_prefix("## ") {
            (true, rest.trim().to_owned())
        } else if let Some(rest) = line.strip_prefix("# ") {
            (true, rest.trim().to_owned())
        } else if let Some(rest) = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
        {
            (false, format!("• {rest}"))
        } else {
            (false, line.trim_start_matches('#').trim().to_owned())
        };
        let width = if heading { 70 } else { 95 };
        for wrapped in wrap_pdf_line(&text, width) {
            lines.push((heading, wrapped));
        }
    }
    if lines.is_empty() {
        lines.push((false, String::new()));
    }
    let pages: Vec<&[(bool, String)]> = lines.chunks(40).collect();
    let mut objects: Vec<String> = Vec::new();
    let kids: Vec<String> = pages
        .iter()
        .enumerate()
        .map(|(index, _)| format!("{} 0 R", 4 + index * 2))
        .collect();
    objects.push("<< /Type /Catalog /Pages 2 0 R >>".to_owned());
    objects.push(format!(
        "<< /Type /Pages /Kids [{}] /Count {} >>",
        kids.join(" "),
        pages.len()
    ));
    objects.push(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_owned(),
    );
    for (index, page_lines) in pages.iter().enumerate() {
        let content_id = 5 + index * 2;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {content_id} 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
        ));
        let mut stream = String::from("BT /F1 11 Tf 48 800 Td 16 TL\n");
        let mut heading_on = false;
        for (heading, line) in *page_lines {
            if *heading && !heading_on {
                stream.push_str("/F1 16 Tf 0.23 0.32 0.29 rg\n");
                heading_on = true;
            } else if !heading && heading_on {
                stream.push_str("/F1 11 Tf 0 0 0 rg\n");
                heading_on = false;
            }
            stream.push_str(&format!("({}) Tj T*\n", pdf_escape(line)));
        }
        stream.push_str("ET");
        objects.push(format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        ));
    }
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
    }
    let xref_offset = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
    pdf.push_str("0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
        objects.len() + 1
    ));
    pdf.into_bytes()
}

fn podcast_transcript(content: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(content) else {
        return content.to_owned();
    };
    let title = value
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Podcast");
    let mut lines = vec![format!("# {title}"), String::new()];
    if let Some(entries) = value.get("lines").and_then(|v| v.as_array()) {
        for entry in entries {
            let speaker = entry
                .get("speaker")
                .and_then(|v| v.as_str())
                .unwrap_or("Voix");
            let text = entry.get("text").and_then(|v| v.as_str()).unwrap_or("");
            if !text.is_empty() {
                lines.push(format!("**{speaker}:** {text}"));
                lines.push(String::new());
            }
        }
    }
    lines.join("\n").trim().to_owned()
}

fn speak_text_to_wav(text: &str, wav_path: &Path) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (text, wav_path);
        Err("synthèse vocale locale indisponible hors Windows".to_owned())
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let dir = wav_path
            .parent()
            .ok_or_else(|| "chemin wav invalide".to_owned())?;
        let script_txt = dir.join("speak.txt");
        fs::write(&script_txt, text)
            .map_err(|error| format!("impossible d'écrire le script vocal : {error}"))?;
        let wav = wav_path.display().to_string().replace('\'', "''");
        let txt = script_txt.display().to_string().replace('\'', "''");
        let command = format!(
            "Add-Type -AssemblyName System.Speech; \
             $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
             $s.SetOutputToWaveFile('{wav}'); \
             Get-Content -LiteralPath '{txt}' -Encoding UTF8 | ForEach-Object {{ if ($_) {{ $s.Speak($_) }} }}; \
             $s.Dispose()"
        );
        let output = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &command])
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|error| format!("PowerShell indisponible : {error}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("synthèse vocale refusée : {stderr}"));
        }
        if !wav_path.exists() {
            return Err("le fichier audio n'a pas été créé".to_owned());
        }
        Ok(())
    }
}

fn podcast_audio(content: &str) -> Option<Vec<u8>> {
    let transcript = podcast_transcript(content);
    if transcript.trim().is_empty() {
        return None;
    }
    let dir = std::env::temp_dir().join(format!("lectio-podcast-{}", std::process::id()));
    fs::create_dir_all(&dir).ok()?;
    let wav_path = dir.join("episode.wav");
    speak_text_to_wav(&transcript.replace("**", ""), &wav_path).ok()?;
    let bytes = fs::read(&wav_path).ok()?;
    let _ = fs::remove_dir_all(&dir);
    Some(bytes)
}

fn run_hidden(cmd: &mut Command) -> std::io::Result<std::process::Output> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.output()
}

fn command_ok(name: &str, arg: &str) -> bool {
    run_hidden(Command::new(name).arg(arg)).is_ok_and(|output| output.status.success())
}

fn binary_present(name: &str, arg: &str) -> bool {
    run_hidden(Command::new(name).arg(arg)).is_ok()
}

fn whisper_available() -> bool {
    binary_present("whisper", "--help") || binary_present("whisper-cli", "-h")
}

fn transcribe_wav_file(path: &Path) -> Result<String, String> {
    let dir = path
        .parent()
        .ok_or_else(|| "fichier audio temporaire invalide".to_owned())?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dictation");
    let path_s = path.to_string_lossy().into_owned();
    let dir_s = dir.to_string_lossy().into_owned();
    let out_stem = dir.join(stem).to_string_lossy().into_owned();
    if binary_present("whisper", "--help") {
        let output = run_hidden(
            Command::new("whisper").args([
                path_s.as_str(),
                "--language",
                "French",
                "--output_format",
                "txt",
                "--output_dir",
                dir_s.as_str(),
                "--fp16",
                "False",
            ]),
        )
        .map_err(|error| format!("Whisper indisponible : {error}"))?;
        if !output.status.success() {
            return Err(format!(
                "transcription refusée : {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
    } else if binary_present("whisper-cli", "-h") {
        let output = run_hidden(
            Command::new("whisper-cli").args([
                "-l",
                "fr",
                "-f",
                path_s.as_str(),
                "-otxt",
                "-of",
                out_stem.as_str(),
            ]),
        )
        .map_err(|error| format!("whisper-cli indisponible : {error}"))?;
        if !output.status.success() {
            return Err(format!(
                "transcription refusée : {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
    } else {
        return Err(
            "Whisper n'est pas installé. Installez-le pour dicter en local.".to_owned(),
        );
    }
    let txt = dir.join(format!("{stem}.txt"));
    let alt = PathBuf::from(format!("{}.txt", path.display()));
    let text = fs::read_to_string(&txt)
        .or_else(|_| fs::read_to_string(&alt))
        .map_err(|_| "Whisper n'a pas produit de texte".to_owned())?;
    let trimmed = text.trim().to_owned();
    if trimmed.is_empty() {
        Err("aucun texte reconnu".to_owned())
    } else {
        Ok(trimmed)
    }
}

/// Writes `primary.<ext>` (converted per format) and `preview.html` on disk.
fn write_artifact_files(
    app: &AppHandle,
    artifact_id: i64,
    format: &str,
    content: &str,
) -> Result<(), String> {
    let dir = artifacts_dir(app)?.join(artifact_id.to_string());
    fs::create_dir_all(&dir)
        .map_err(|error| format!("impossible de créer le dossier de l'artefact : {error}"))?;
    let (bytes, ext) = match format {
        "docx" => (make_docx(content), "docx"),
        "xlsx" => (make_xlsx(content), "xlsx"),
        "pdf" => (make_pdf(content), "pdf"),
        "podcast" => match podcast_audio(content) {
            Some(wav) => (wav, "wav"),
            None => (podcast_transcript(content).into_bytes(), "md"),
        },
        _ => (content.as_bytes().to_vec(), primary_spec(format).0),
    };
    fs::write(dir.join(format!("primary.{ext}")), bytes)
        .map_err(|error| format!("écriture de l'artefact impossible : {error}"))?;
    let preview_body = if format == "podcast" {
        podcast_transcript(content)
    } else {
        content.to_owned()
    };
    let preview = if format == "html" {
        content.to_owned()
    } else {
        format!(
            "<!doctype html><html><head><meta charset=\"utf-8\"><style>body{{font-family:sans-serif;padding:24px;line-height:1.5}}pre{{white-space:pre-wrap}}</style></head><body><pre>{}</pre></body></html>",
            xml_escape(&preview_body)
        )
    };
    fs::write(dir.join("preview.html"), preview)
        .map_err(|error| format!("écriture de l'aperçu impossible : {error}"))?;
    Ok(())
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Generates a local Studio artifact (quiz, report, or mindmap) across selected documents and persists it.
#[tauri::command]
fn generate_studio_artifact(
    app: AppHandle,
    document_ids: Vec<i64>,
    kind: String,
    chat_model: Option<String>,
) -> Result<NoteDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    if document_ids.is_empty() {
        return Err("sélectionnez au moins une source".to_owned());
    }

    let mut page_chunks: Vec<(PageNumber, String)> = Vec::new();
    let mut titles = Vec::new();
    let per_doc = (16 / document_ids.len()).max(2);

    for raw_id in &document_ids {
        let doc_id = DocumentId::new(*raw_id);
        if let Some(doc) = store.document(doc_id).map_err(|error| error.to_string())? {
            titles.push(doc.title);
        }
        let chunks = store
            .document_chunks(doc_id, per_doc)
            .map_err(|error| error.to_string())?;
        page_chunks.extend(chunks.into_iter().map(|(_, page_no, text)| (page_no, text)));
    }

    let (studio_kind, note_kind, label) = match kind.as_str() {
        "quiz" => (StudioKind::Quiz, NoteKind::Quiz, "Quiz de révision"),
        "report" => (StudioKind::Report, NoteKind::Report, "Fiche de révision"),
        "mindmap" => (StudioKind::MindMap, NoteKind::MindMap, "Carte mentale"),
        "podcast" => (StudioKind::Podcast, NoteKind::Podcast, "Script de podcast"),
        other => return Err(format!("type Studio inconnu : {other}")),
    };

    let config = llm_config_from_store(&store, chat_model.clone());

    let combined_title = if titles.is_empty() {
        "Sources sélectionnées".to_owned()
    } else {
        titles.join(" + ")
    };

    let content = LocalLlmClient::new(config)
        .generate_studio(studio_kind, &combined_title, &page_chunks)
        .map_err(|error| error.to_string())?;

    let primary_doc = document_ids.first().copied().map(DocumentId::new);
    let note = store
        .create_note(primary_doc, note_kind, label, &content)
        .map_err(|error| error.to_string())?;
    Ok(NoteDto::from(note))
}

/// Creates a persisted user note.
#[tauri::command]
fn create_note(
    app: AppHandle,
    document_id: Option<i64>,
    title: String,
    content: String,
) -> Result<NoteDto, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let note = store
        .create_note(
            document_id.map(DocumentId::new),
            NoteKind::Note,
            &title,
            &content,
        )
        .map_err(|error| error.to_string())?;
    Ok(NoteDto::from(note))
}

/// Lists saved notes and Studio artifacts.
#[tauri::command]
fn list_notes(app: AppHandle, document_id: Option<i64>) -> Result<Vec<NoteDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let notes = store
        .notes(document_id.map(DocumentId::new))
        .map_err(|error| error.to_string())?;
    Ok(notes.into_iter().map(NoteDto::from).collect())
}

/// Deletes a saved note or Studio artifact.
#[tauri::command]
fn delete_note(app: AppHandle, note_id: i64) -> Result<(), String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store.delete_note(note_id).map_err(|error| error.to_string())
}

/// Local optional capabilities detected on the user's machine.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalCapabilities {
    ocr_available: bool,
    audio_studio_available: bool,
    whisper_available: bool,
    ollama_available: bool,
}

fn ollama_reachable() -> bool {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(1))
        .timeout_read(Duration::from_secs(2))
        .build()
        .get("http://127.0.0.1:11434/api/tags")
        .call()
        .is_ok()
}

/// Checks whether optional local tools (Ollama, Tesseract, Whisper/FFmpeg) are available.
#[tauri::command]
fn check_capabilities() -> LocalCapabilities {
    let ocr_available = TesseractOcr::is_available();
    let whisper_ok = whisper_available();
    let ffmpeg_ok = command_ok("ffmpeg", "-version");

    LocalCapabilities {
        ocr_available,
        audio_studio_available: whisper_ok && ffmpeg_ok,
        whisper_available: whisper_ok,
        ollama_available: ollama_reachable(),
    }
}

/// Transcribes a local WAV (base64) with Whisper when the binary is installed.
#[tauri::command]
fn transcribe_audio(audio_base64: String) -> Result<String, String> {
    if !whisper_available() {
        return Err(
            "Whisper n'est pas installé. Installez-le pour dicter en local.".to_owned(),
        );
    }
    let bytes = BASE64_STANDARD
        .decode(audio_base64.trim())
        .map_err(|error| format!("audio invalide : {error}"))?;
    if bytes.len() < 44 {
        return Err("enregistrement trop court".to_owned());
    }
    let dir = std::env::temp_dir().join(format!("lectio-stt-{}", std::process::id()));
    fs::create_dir_all(&dir)
        .map_err(|error| format!("impossible de préparer la dictée : {error}"))?;
    let wav_path = dir.join("dictation.wav");
    fs::write(&wav_path, bytes)
        .map_err(|error| format!("impossible d'écrire l'audio : {error}"))?;
    let text = transcribe_wav_file(&wav_path);
    let _ = fs::remove_dir_all(&dir);
    text
}

/// Lists Ollama models plus ONNX embedding bundles under `models_dir`.
#[tauri::command]
async fn list_local_models(app: AppHandle) -> Result<Vec<LocalModelInfo>, String> {
    let db_path = database_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let store = Store::open(&db_path).map_err(|error| error.to_string())?;
        let models_dir = models_dir_from(&app, &store);
        let config = llm_config_from_store(&store, None);
        let mut models = LocalLlmClient::new(config)
            .list_local_models()
            .unwrap_or_default();
        let mut seen = std::collections::HashSet::new();
        let mut push_onnx = |bundle: OnnxEmbedderInfo| {
            if !seen.insert(bundle.id.clone()) {
                return;
            }
            let size = fs::metadata(bundle.path.join("model.onnx"))
                .map(|meta| meta.len())
                .unwrap_or(0);
            models.push(LocalModelInfo {
                name: bundle.id,
                size,
                capabilities: vec!["embedding".to_owned()],
            });
        };
        for bundle in discover_onnx_embedders(&models_dir) {
            push_onnx(bundle);
        }
        if let Some(path) = bundled_embedder_dir(&app) {
            push_onnx(OnnxEmbedderInfo {
                id: BUNDLED_EMBEDDER_ID.to_owned(),
                path,
            });
        }
        Ok(models)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Downloads a model onto the local Ollama server.
#[tauri::command]
async fn pull_local_model(app: AppHandle, model: String) -> Result<(), String> {
    let db_path = database_path(&app)?;
    let emitter = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = Store::open(&db_path).map_err(|error| error.to_string())?;
        let config = llm_config_from_store(&store, None);
        let label = model.clone();
        LocalLlmClient::new(config)
            .pull_local_model_progress(&model, |completed, total, status| {
                let percent = if total > 0 {
                    ((completed as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };
                let _ = emitter.emit(
                    "pull-progress",
                    serde_json::json!({
                        "model": label,
                        "status": status,
                        "completed": completed,
                        "total": total,
                        "percent": percent,
                    }),
                );
            })
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Returns the application version declared in `tauri.conf.json`.
#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Result of a manual update check against the project's GitHub releases.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckResult {
    current_version: String,
    latest_version: Option<String>,
    update_available: bool,
    release_url: Option<String>,
}

fn parse_version(version: &str) -> Option<(u64, u64, u64)> {
    let cleaned = version.trim().trim_start_matches(|c| c == 'v' || c == 'V');
    let core = cleaned
        .split(|c| c == '-' || c == '+')
        .next()
        .unwrap_or(cleaned);
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

/// Checks the latest published release on GitHub. Only runs when the user asks for it.
#[tauri::command]
fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current = app.package_info().version.to_string();
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(8))
        .build();
    let url = "https://api.github.com/repos/HE11032006/RAG-IA/releases/latest";
    let response = match agent
        .get(url)
        .set("User-Agent", "Lectio")
        .set("Accept", "application/vnd.github+json")
        .call()
    {
        Ok(response) => response,
        Err(ureq::Error::Status(404, _)) => {
            return Ok(UpdateCheckResult {
                current_version: current,
                latest_version: None,
                update_available: false,
                release_url: None,
            });
        }
        Err(error) => return Err(format!("vérification impossible : {error}")),
    };
    let payload: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("réponse de mise à jour invalide : {error}"))?;
    let tag = payload
        .get("tag_name")
        .and_then(serde_json::Value::as_str)
        .map(|value| {
            value
                .trim()
                .trim_start_matches(|c| c == 'v' || c == 'V')
                .to_owned()
        })
        .filter(|value| !value.is_empty());
    let release_url = payload
        .get("html_url")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let update_available = match (
        parse_version(&current),
        tag.as_deref().and_then(parse_version),
    ) {
        (Some(current_version), Some(latest_version)) => latest_version > current_version,
        _ => false,
    };
    Ok(UpdateCheckResult {
        current_version: current,
        latest_version: tag,
        update_available,
        release_url,
    })
}

/// Re-embeds all chunks of all documents with the currently configured embedding model.
#[tauri::command]
fn reindex_all_documents_vectors(app: AppHandle) -> Result<usize, String> {
    let mut store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let models_dir = models_dir_from(&app, &store);
    let documents = store.documents().map_err(|error| error.to_string())?;
    let mut total = 0_usize;
    for document in documents {
        total += index_document_embeddings(&app, &mut store, document.id, &models_dir)?;
    }
    Ok(total)
}

/// Reads all persisted application settings from SQLite.
#[tauri::command]
fn get_app_settings(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    store.get_settings().map_err(|error| error.to_string())
}

/// Saves a batch of key-value settings into SQLite.
#[tauri::command]
fn save_app_settings(app: AppHandle, settings: HashMap<String, String>) -> Result<(), String> {
    if let Some(path) = settings.get("library_dir").map(|value| value.trim()).filter(|value| !value.is_empty()) {
        write_library_dir_pointer(&app, Path::new(path))?;
    }
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    for (k, v) in settings {
        store.set_setting(&k, &v).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Writes the library location pointer used on next launch.
#[tauri::command]
fn set_library_dir(app: AppHandle, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("dossier bibliothèque vide".to_owned());
    }
    let dir = PathBuf::from(trimmed);
    write_library_dir_pointer(&app, &dir)?;
    let store = Store::open(dir.join("textocr.db")).map_err(|error| error.to_string())?;
    store
        .set_setting("library_dir", &dir.to_string_lossy())
        .map_err(|error| error.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Opens the library folder in the system file manager.
#[tauri::command]
fn open_library_dir(app: AppHandle) -> Result<String, String> {
    let dir = library_dir(&app)?;
    open_path_in_explorer(&dir)?;
    Ok(dir.to_string_lossy().into_owned())
}

fn open_path_in_explorer(path: &Path) -> Result<(), String> {
    let result = if cfg!(target_os = "windows") {
        Command::new("explorer").arg(path).spawn()
    } else if cfg!(target_os = "macos") {
        Command::new("open").arg(path).spawn()
    } else {
        Command::new("xdg-open").arg(path).spawn()
    };
    result.map(|_| ()).map_err(|error| format!("impossible d'ouvrir le dossier : {error}"))
}

/// Deletes rendered page previews (`page_cache`).
#[tauri::command]
fn clear_page_cache(app: AppHandle) -> Result<u64, String> {
    let dir = page_cache_dir(&app)?;
    let bytes = dir_size_bytes(&dir);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|error| format!("impossible de vider le cache : {error}"))?;
    }
    Ok(bytes)
}

/// Writes an anonymized diagnostic JSON next to the library (no PDF text).
#[tauri::command]
fn export_diagnostics(app: AppHandle) -> Result<String, String> {
    let dir = library_dir(&app)?;
    let store = Store::open(dir.join("textocr.db")).map_err(|error| error.to_string())?;
    let settings = store.get_settings().map_err(|error| error.to_string())?;
    let docs = store.documents().map_err(|error| error.to_string())?;
    let payload = serde_json::json!({
        "app": "lectio",
        "version": app.package_info().version.to_string(),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "ocrAvailable": TesseractOcr::is_available(),
        "whisperAvailable": whisper_available(),
        "documentCount": docs.len(),
        "chatModel": settings.get("chat_model"),
        "embedModel": settings.get("embed_model"),
        "onnxBundleCount": discover_onnx_embedders(&models_dir_from(&app, &store)).len(),
        "note": "aucun texte de PDF, aucun chemin source",
    });
    let path = dir.join("lectio-diagnostic.json");
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|error| format!("diagnostic illisible : {error}"))?;
    fs::write(&path, bytes)
        .map_err(|error| format!("impossible d'écrire le diagnostic : {error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Storage statistics for the local library directory.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StorageStats {
    data_dir: String,
    total_bytes: u64,
    document_count: usize,
}

/// Returns the local data directory path, disk usage, and document count.
#[tauri::command]
fn get_storage_stats(app: AppHandle) -> Result<StorageStats, String> {
    let dir = data_dir(&app)?;
    let store = Store::open(dir.join("textocr.db")).map_err(|error| error.to_string())?;
    let docs = store.documents().map_err(|error| error.to_string())?;
    let total_bytes = dir_size_bytes(&dir);

    Ok(StorageStats {
        data_dir: dir.to_string_lossy().into_owned(),
        total_bytes,
        document_count: docs.len(),
    })
}

fn dir_size_bytes(path: &PathBuf) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut sum = 0_u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            sum += dir_size_bytes(&p);
        } else if let Ok(meta) = entry.metadata() {
            sum += meta.len();
        }
    }
    sum
}

/// Rejoue les frames d'un run en cours à partir du numéro de séquence `after`.
/// Permet à une fenêtre qui se recharge de récupérer ce qu'elle a manqué.
#[tauri::command]
fn follow_run(session_id: i64, after: u64) -> Result<Vec<(u64, ChatStreamEvent)>, String> {
    let registry = CHAT_RUNS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|e| format!("registry poisoned: {e}"))?;
    let run = registry
        .get(&session_id)
        .ok_or_else(|| "run introuvable".to_owned())?;
    let frames: Vec<(u64, ChatStreamEvent)> = run
        .frames
        .iter()
        .filter(|(seq, _)| *seq > after)
        .cloned()
        .collect();
    Ok(frames)
}

/// Arrête un run en cours.
#[tauri::command]
fn stop_run(session_id: i64) -> Result<(), String> {
    let mut registry = CHAT_RUNS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|e| format!("registry poisoned: {e}"))?;
    if let Some(run) = registry.get_mut(&session_id) {
        run.state = RunState::Stopped;
        Ok(())
    } else {
        Err("run introuvable".to_owned())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_library_documents,
            list_workspaces,
            create_workspace,
            rename_workspace,
            delete_workspace,
            list_folders,
            create_folder,
            rename_folder,
            delete_folder,
            set_document_folder,
            set_folder_parent,
            import_pdf,
            cancel_import,
            set_document_icon,
            reindex_document_vectors,
            rename_document,
            delete_document,
            search_document,
            create_session,
            list_sessions,
            delete_session,
            rename_session,
            get_session_messages,
            ask_document,
            follow_run,
            stop_run,
            render_document_page,
            generate_studio_artifact,
            get_onboarding_status,
            complete_onboarding,
            list_studio_formats,
            create_studio_job,
            list_artifacts,
            delete_artifact,
            cancel_artifact,
            regenerate_artifact,
            read_artifact_file,
            get_citation_chunk,
            create_note,
            list_notes,
            delete_note,
            check_capabilities,
            transcribe_audio,
            list_local_models,
            pull_local_model,
            app_version,
            check_for_updates,
            reindex_all_documents_vectors,
            get_app_settings,
            save_app_settings,
            set_library_dir,
            open_library_dir,
            clear_page_cache,
            export_diagnostics,
            get_storage_stats
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod export_tests {
    use super::{make_docx, make_pdf, podcast_transcript};

    #[test]
    fn docx_is_a_zip() {
        let bytes = make_docx("# Titre\n\nUn paragraphe\n- puce");
        assert_eq!(&bytes[..2], b"PK");
        assert!(bytes.len() > 200);
    }

    #[test]
    fn pdf_has_header_and_winansi_font() {
        let bytes = make_pdf("# Titre\nCafé et révision");
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.starts_with("%PDF"));
        assert!(text.contains("/WinAnsiEncoding"));
    }

    #[test]
    fn podcast_transcript_from_json() {
        let raw = r#"{"title":"Révision","lines":[{"speaker":"Léa","text":"Bonjour"}]}"#;
        let out = podcast_transcript(raw);
        assert!(out.contains("# Révision"));
        assert!(out.contains("Léa"));
        assert!(out.contains("Bonjour"));
    }
}
