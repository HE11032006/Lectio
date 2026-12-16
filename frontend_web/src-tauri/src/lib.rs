//! Desktop shell for the local, source-first PDF revision application.

use std::{fs, path::PathBuf};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use core_rag::{
    ingest_pdf, CitationRecord, DocumentId, LocalLlmClient, LocalLlmConfig, MessageRecord,
    MessageRole, PageNumber, PdfBackend, PdfiumBackend, SearchHit, SessionId, SessionRecord,
    Store, StudioKind,
};
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Document metadata safe to expose to the React interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryDocument {
    id: i64,
    title: String,
    page_count: u32,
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
                    page_no: c.page_no.get(),
                    rank: c.rank,
                    score: c.score,
                })
                .collect(),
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

    let config = LocalLlmConfig::default();
    let llm = LocalLlmClient::new(config.clone());
    if let Ok(chunks) = store.document_chunks(report.document_id, 500) {
        for batch in chunks.chunks(32) {
            let texts: Vec<&str> = batch.iter().map(|(_, _, text)| text.as_str()).collect();
            if let Ok(vectors) = llm.embed_texts(&texts) {
                let pairs: Vec<_> = batch
                    .iter()
                    .zip(vectors)
                    .map(|((chunk_id, _, _), vec)| (*chunk_id, vec))
                    .collect();
                let _ = store.upsert_chunk_embeddings(&config.embed_model, &pairs);
            } else {
                break;
            }
        }
    }

    Ok(LibraryDocument {
        id: report.document_id.get(),
        title: report.title,
        page_count: report.page_count,
    })
}

/// Searches passages in an indexed document using BM25.
#[tauri::command]
fn search_document(
    app: AppHandle,
    document_id: i64,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHitDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let hits = store
        .search_bm25(
            Some(DocumentId::new(document_id)),
            &query,
            limit.unwrap_or(5),
        )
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

/// Returns all messages in a discussion session.
#[tauri::command]
fn get_session_messages(app: AppHandle, session_id: i64) -> Result<Vec<MessageDto>, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let messages = store
        .messages(SessionId::new(session_id))
        .map_err(|error| error.to_string())?;
    Ok(messages.into_iter().map(MessageDto::from).collect())
}

/// Asks a question on a document, persists the turn, and returns the source-grounded response.
#[tauri::command]
fn ask_document(
    app: AppHandle,
    session_id: i64,
    document_id: i64,
    question: String,
    chat_model: Option<String>,
) -> Result<MessageDto, String> {
    let mut store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let sess_id = SessionId::new(session_id);
    let doc_id = DocumentId::new(document_id);

    store
        .add_message(sess_id, MessageRole::User, &question, &[])
        .map_err(|error| error.to_string())?;

    let mut config = LocalLlmConfig::default();
    if let Some(model) = chat_model.filter(|m| !m.trim().is_empty()) {
        config.chat_model = model;
    }
    let llm = LocalLlmClient::new(config);
    let hits = match llm.embed_texts(&[question.as_str()]) {
        Ok(embeds) if !embeds.is_empty() => store
            .search_hybrid(Some(doc_id), &question, &embeds[0], 4)
            .map_err(|error| error.to_string())?,
        _ => store
            .search_bm25(Some(doc_id), &question, 4)
            .map_err(|error| error.to_string())?,
    };

    let (answer, citations) = if hits.is_empty() {
        (
            "Aucun passage pertinent n'a été trouvé dans ce document pour cette question."
                .to_owned(),
            Vec::new(),
        )
    } else {
        let mut cits = Vec::with_capacity(hits.len());
        for (idx, hit) in hits.iter().enumerate() {
            cits.push(CitationRecord {
                chunk_id: hit.chunk_id,
                page_no: hit.page_no,
                rank: u32::try_from(idx + 1).unwrap_or(u32::MAX),
                score: hit.score,
            });
        }

        let content = match llm.synthesize_answer(&question, &hits) {
            Ok(synthesized) => synthesized,
            Err(_) => {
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
        (content, cits)
    };

    store
        .add_message(sess_id, MessageRole::Assistant, &answer, &citations)
        .map_err(|error| error.to_string())?;

    let messages = store.messages(sess_id).map_err(|error| error.to_string())?;
    messages
        .into_iter()
        .last()
        .map(MessageDto::from)
        .ok_or_else(|| "impossible de relire le message enregistré".to_owned())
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

/// Generates a local Studio artifact (quiz, report, or mindmap) for a document.
#[tauri::command]
fn generate_studio_artifact(
    app: AppHandle,
    document_id: i64,
    kind: String,
    chat_model: Option<String>,
) -> Result<String, String> {
    let store = Store::open(&database_path(&app)?).map_err(|error| error.to_string())?;
    let doc_id = DocumentId::new(document_id);
    let doc = store
        .document(doc_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "document introuvable".to_owned())?;

    let chunks = store
        .document_chunks(doc_id, 16)
        .map_err(|error| error.to_string())?;
    let page_chunks: Vec<(PageNumber, String)> = chunks
        .into_iter()
        .map(|(_, page_no, text)| (page_no, text))
        .collect();

    let studio_kind = match kind.as_str() {
        "quiz" => StudioKind::Quiz,
        "report" => StudioKind::Report,
        "mindmap" => StudioKind::MindMap,
        other => return Err(format!("type Studio inconnu : {other}")),
    };

    let mut config = LocalLlmConfig::default();
    if let Some(model) = chat_model.filter(|m| !m.trim().is_empty()) {
        config.chat_model = model;
    }

    LocalLlmClient::new(config)
        .generate_studio(studio_kind, &doc.title, &page_chunks)
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_library_documents,
            import_pdf,
            search_document,
            create_session,
            list_sessions,
            get_session_messages,
            ask_document,
            render_document_page,
            generate_studio_artifact
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
