//! Desktop shell for the local, source-first PDF revision application.

use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use core_rag::{
    assess_retrieval_confidence, ingest_pdf, rerank_hits, CitationRecord, DocumentId,
    LocalLlmClient, LocalLlmConfig, LocalModelInfo, MessageRecord, MessageRole, NoteKind,
    NoteRecord, PageNumber, PdfBackend, PdfiumBackend, RetrievalConfidence, SearchHit, SessionId,
    SessionRecord, Store, StudioKind, TesseractOcr,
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

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("impossible de déterminer le dossier de données : {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("impossible de créer le dossier de données : {error}"))?;
    Ok(dir)
}

fn database_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("textocr.db"))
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

fn index_document_embeddings(store: &mut Store, doc_id: DocumentId) -> Result<usize, String> {
    let config = llm_config_from_store(store, None);
    let llm = LocalLlmClient::new(config.clone());
    let chunks = store
        .document_chunks(doc_id, 500)
        .map_err(|error| error.to_string())?;
    let mut total = 0_usize;

    for batch in chunks.chunks(32) {
        let texts: Vec<&str> = batch.iter().map(|(_, _, text)| text.as_str()).collect();
        let vectors = llm.embed_texts(&texts).map_err(|error| error.to_string())?;
        let pairs: Vec<_> = batch
            .iter()
            .zip(vectors)
            .map(|((chunk_id, _, _), vec)| (*chunk_id, vec))
            .collect();
        total += pairs.len();
        store
            .upsert_chunk_embeddings(&config.embed_model, &pairs)
            .map_err(|error| error.to_string())?;
    }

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
                })
                .collect()
        })
}

/// Imports a PDF atomically into the local library and indexes its text (and vectors if Ollama is running).
#[tauri::command]
fn import_pdf(app: AppHandle, path: String) -> Result<LibraryDocument, String> {
    let lib_dir = data_dir(&app)?;
    let mut store = Store::open(lib_dir.join("textocr.db")).map_err(|error| error.to_string())?;
    let backend = PdfiumBackend::new();
    let report = ingest_pdf(&mut store, &backend, &PathBuf::from(path), &lib_dir)
        .map_err(|error| error.to_string())?;

    let _ = index_document_embeddings(&mut store, report.document_id);

    Ok(LibraryDocument {
        id: report.document_id.get(),
        title: report.title,
        page_count: report.page_count,
        icon: None,
    })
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
    index_document_embeddings(&mut store, DocumentId::new(document_id))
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

/// Searches passages across one or more documents using BM25.
#[tauri::command]
fn search_document(
    app: AppHandle,
    document_ids: Vec<i64>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHitDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let ids: Vec<DocumentId> = document_ids.into_iter().map(DocumentId::new).collect();
    let hits = store
        .search_bm25(&ids, &query, limit.unwrap_or(5))
        .map_err(|error| error.to_string())?;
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

    let config = llm_config_from_store(&store, chat_model.clone());
    let llm = LocalLlmClient::new(config);

    let top_k = match effort.as_deref() {
        Some("Rapide") => 3,
        Some("Approfondi") => 8,
        _ => 5,
    };

    let candidates = match llm.embed_texts(&[question.as_str()]) {
        Ok(embeds) if !embeds.is_empty() => store
            .search_hybrid(&doc_ids, &question, &embeds[0], 24)
            .map_err(|error| error.to_string())?,
        _ => store
            .search_bm25(&doc_ids, &question, 24)
            .map_err(|error| error.to_string())?,
    };
    let hits = rerank_hits(&question, candidates, top_k);
    let confidence = assess_retrieval_confidence(&question, &hits);

    let app_clone = app.clone();
    let question_clone = question.clone();
    let hits_clone = hits.clone();
    let confidence_clone = confidence;
    tauri::async_runtime::spawn(async move {
        let app_err = app_clone.clone();
        if let Err(err) = run_chat_stream(
            app_clone,
            session_id,
            user_message_id,
            assistant_message_id,
            prompt_history,
            question_clone,
            hits_clone,
            confidence_clone,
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

/// Corps asynchrone d'un run : recherche, rerank, synthèse en stream.
async fn run_chat_stream(
    app: AppHandle,
    session_id: i64,
    user_message_id: i64,
    assistant_message_id: i64,
    prompt_history: Vec<(String, String)>,
    question: String,
    hits: Vec<SearchHit>,
    confidence: RetrievalConfidence,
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

    match confidence {
        RetrievalConfidence::Insufficient => {
            let text = "Aucun passage suffisamment pertinent n'a été trouvé dans les sources sélectionnées pour répondre avec fiabilité."
                .to_owned();
            store
                .update_message(assistant_message_id, &text, &[])
                .map_err(|error| error.to_string())?;
            add_frame(
                &app,
                session_id,
                ChatStreamEvent::Completed { text },
            );
            add_frame(&app, session_id, ChatStreamEvent::Done);
            return Ok(());
        }
        RetrievalConfidence::Confident | RetrievalConfidence::Uncertain => {
            // Build citation catalogue.
            let items: Vec<serde_json::Value> = hits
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
                &app,
                session_id,
                ChatStreamEvent::Citations {
                    items: serde_json::json!(items),
                },
            );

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

            let mut raw_answer = String::new();
            let app_for_stream = app.clone();
            let result = llm.synthesize_answer_stream(
                &question,
                &hits,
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
            );

            let final_answer = match result {
                Ok(synthesized) => synthesized,
                Err(_) => {
                    add_frame(
                        &app,
                        session_id,
                        ChatStreamEvent::Error {
                            kind: "model_unavailable".to_owned(),
                            message: "Modèle local non détecté sur localhost:11434 — passages bruts retrouvés :"
                                .to_owned(),
                        },
                    );
                    let mut lines = vec![
                        "(Modèle local non détecté sur localhost:11434 — passages bruts retrouvés :)"
                            .to_owned(),
                    ];
                    for hit in &hits {
                        lines.push(format!("\n[Page {}] {}", hit.page_no.get(), hit.text));
                    }
                    lines.join("\n")
                }
            };

            let final_answer = if confidence == RetrievalConfidence::Uncertain {
                format!(
                    "⚠️ Résultats incertains (correspondance lexicale faible) :\n\n{final_answer}"
                )
            } else {
                final_answer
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
    }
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
    let backend = PdfiumBackend::new();
    let png = backend
        .render_page(&PathBuf::from(doc.managed_path), page, width.unwrap_or(900))
        .map_err(|error| error.to_string())?;

    Ok(format!("data:image/png;base64,{}", BASE64_STANDARD.encode(png)))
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
}

/// Checks whether optional local tools (Tesseract OCR, Whisper/FFmpeg for Audio Studio) are available.
#[tauri::command]
fn check_capabilities() -> LocalCapabilities {
    let ocr_available = TesseractOcr::is_available();
    let whisper_ok = std::process::Command::new("whisper")
        .arg("--help")
        .output()
        .is_ok_and(|o| o.status.success());
    let ffmpeg_ok = std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|o| o.status.success());

    LocalCapabilities {
        ocr_available,
        audio_studio_available: whisper_ok && ffmpeg_ok,
    }
}

/// Lists models installed on the local Ollama server.
#[tauri::command]
fn list_local_models() -> Result<Vec<LocalModelInfo>, String> {
    LocalLlmClient::new(LocalLlmConfig::default())
        .list_local_models()
        .map_err(|error| error.to_string())
}

/// Downloads a model onto the local Ollama server.
#[tauri::command]
fn pull_local_model(model: String) -> Result<(), String> {
    LocalLlmClient::new(LocalLlmConfig::default())
        .pull_local_model(&model)
        .map_err(|error| error.to_string())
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
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    for (k, v) in settings {
        store.set_setting(&k, &v).map_err(|error| error.to_string())?;
    }
    Ok(())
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
            import_pdf,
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
            create_note,
            list_notes,
            delete_note,
            check_capabilities,
            list_local_models,
            pull_local_model,
            get_app_settings,
            save_app_settings,
            get_storage_stats
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
