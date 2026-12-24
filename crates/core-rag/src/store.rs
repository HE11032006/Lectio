//! Persistent SQLite store for documents, FTS5 lexical search, vector embeddings, and chat sessions.

use std::{collections::HashMap, path::Path};

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::{ChunkDraft, CoreError, ExtractedPage, PageNumber};

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    source_path TEXT NOT NULL,
    managed_path TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    page_count INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'indexed',
    icon TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    workspace_id INTEGER NOT NULL DEFAULT 1,
    document_type TEXT NOT NULL DEFAULT 'FILE',
    content_hash TEXT,
    dedup_key TEXT,
    document_metadata TEXT NOT NULL DEFAULT '{}',
    folder_id INTEGER,
    embedding_index_id INTEGER,
    error_message TEXT
);

CREATE TABLE IF NOT EXISTS workspaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS library_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL DEFAULT 1,
    parent_id INTEGER,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS embedding_indexes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    spec TEXT NOT NULL,
    vector_table TEXT NOT NULL DEFAULT 'chunk_embeddings',
    state TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_no INTEGER NOT NULL,
    text TEXT NOT NULL,
    is_poor_text INTEGER NOT NULL DEFAULT 0,
    UNIQUE(document_id, page_no)
);

CREATE TABLE IF NOT EXISTS chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_no INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id, page_no, ordinal);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    text,
    content='chunks',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
    INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO chunks_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TABLE IF NOT EXISTS chunk_embeddings (
    chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    embedding_index_id INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    history_start_message_id INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);

CREATE TABLE IF NOT EXISTS message_citations (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
    page_no INTEGER NOT NULL,
    rank INTEGER NOT NULL,
    score REAL NOT NULL,
    PRIMARY KEY (message_id, chunk_id)
);

CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    format TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    generation INTEGER NOT NULL DEFAULT 1,
    metadata TEXT NOT NULL DEFAULT '{}',
    error_message TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

/// Strong identifier for an indexed document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DocumentId(i64);

impl DocumentId {
    /// Creates a [`DocumentId`] from a raw SQLite row ID.
    #[must_use]
    pub const fn new(id: i64) -> Self {
        Self(id)
    }

    /// Returns the underlying SQLite row ID.
    #[must_use]
    pub const fn get(self) -> i64 {
        self.0
    }
}

/// Strong identifier for an indexed text chunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ChunkId(i64);

impl ChunkId {
    /// Creates a [`ChunkId`] from a raw SQLite row ID.
    #[must_use]
    pub const fn new(id: i64) -> Self {
        Self(id)
    }

    /// Returns the underlying SQLite row ID.
    #[must_use]
    pub const fn get(self) -> i64 {
        self.0
    }
}

/// Strong identifier for a discussion session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SessionId(i64);

impl SessionId {
    /// Creates a [`SessionId`] from a raw SQLite row ID.
    #[must_use]
    pub const fn new(id: i64) -> Self {
        Self(id)
    }

    /// Returns the underlying SQLite row ID.
    #[must_use]
    pub const fn get(self) -> i64 {
        self.0
    }
}

/// Lifecycle state of an indexed document in the local library.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentStatus {
    /// All usable pages were extracted and indexed.
    Indexed,
    /// Some pages failed extraction or rendering.
    Partial,
    /// Document has insufficient extractable text for search.
    Unsearchable,
    /// Managed PDF copy or library root is temporarily inaccessible.
    Unavailable,
    /// Queued for indexing (job lifecycle).
    Pending,
    /// Indexation running.
    Processing,
    /// Fully indexed and searchable (alias of the `ready` terminal state).
    Ready,
    /// Indexing failed (see document `error_message`).
    Failed,
    /// Cancelled before completion.
    Cancelled,
}

impl DocumentStatus {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Indexed => "indexed",
            Self::Partial => "partial",
            Self::Unsearchable => "unsearchable",
            Self::Unavailable => "unavailable",
            Self::Pending => "pending",
            Self::Processing => "processing",
            Self::Ready => "ready",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    fn from_str(value: &str) -> Result<Self, CoreError> {
        match value {
            "indexed" => Ok(Self::Indexed),
            "partial" => Ok(Self::Partial),
            "unsearchable" => Ok(Self::Unsearchable),
            "unavailable" => Ok(Self::Unavailable),
            "pending" => Ok(Self::Pending),
            "processing" => Ok(Self::Processing),
            "ready" => Ok(Self::Ready),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(CoreError::InvalidData(format!("unknown document status: {other}"))),
        }
    }
}

/// A library folder grouping documents inside a workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderRecord {
    /// Folder identifier.
    pub id: i64,
    /// Owning workspace.
    pub workspace_id: i64,
    /// Parent folder, `None` at the workspace root.
    pub parent_id: Option<i64>,
    /// Display name.
    pub name: String,
    /// Unix timestamp (seconds) when the folder was created.
    pub created_at: i64,
}

/// Persistent metadata for an indexed document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentRecord {
    /// Unique identifier in the local store.
    pub id: DocumentId,
    /// Display title of the document.
    pub title: String,
    /// Original source path selected by the user.
    pub source_path: String,
    /// Application-managed local PDF path.
    pub managed_path: String,
    /// Content hash of the managed PDF.
    pub source_hash: String,
    /// Total number of pages in the PDF.
    pub page_count: u32,
    /// Indexing status of the document.
    pub status: DocumentStatus,
    /// Optional custom icon or emoji chosen by the user.
    pub icon: Option<String>,
    /// Unix timestamp (seconds) when the document was added.
    pub created_at: i64,
    /// Owning workspace (default library is 1).
    pub workspace_id: i64,
    /// `FILE` / `NOTE` / `ARTIFACT`.
    pub document_type: String,
    /// Hash of the file content (same value as `dedup_key`).
    pub content_hash: String,
    /// Deduplication key within the workspace.
    pub dedup_key: Option<String>,
    /// Free-form JSON metadata (mime type, size, suffix…).
    pub document_metadata: String,
    /// Library folder, `None` at the root.
    pub folder_id: Option<i64>,
    /// Embedding index this document was vectorized into.
    pub embedding_index_id: Option<i64>,
    /// Failure reason when status is `failed`.
    pub error_message: Option<String>,
}

/// A library workspace (documents and their sessions live inside one).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceRecord {
    /// Unique identifier.
    pub id: i64,
    /// Display name.
    pub name: String,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
    /// Unix timestamp (seconds) of last update.
    pub updated_at: i64,
}

/// One versioned embedding index: which spec built the vectors, and where they live.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingIndexRecord {
    /// Unique identifier.
    pub id: i64,
    /// Serialized `EmbedderSpec` (JSON).
    pub spec: String,
    /// Table holding the vectors.
    pub vector_table: String,
    /// States: `ACTIVE` / `BUILDING` / `RETIRED`.
    pub state: String,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
}

/// Input payload for inserting a new document atomically.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewDocument {
    /// Display title of the document.
    pub title: String,
    /// Original source path selected by the user.
    pub source_path: String,
    /// Application-managed local PDF path.
    pub managed_path: String,
    /// Content hash of the managed PDF.
    pub source_hash: String,
    /// Total number of pages in the PDF.
    pub page_count: u32,
    /// Indexing status of the document.
    pub status: DocumentStatus,
    /// Owning workspace (default library is 1).
    pub workspace_id: i64,
    /// `FILE` / `NOTE` / `ARTIFACT`.
    pub document_type: String,
    /// Free-form JSON metadata.
    pub document_metadata: String,
    /// Library folder, `None` at the root.
    pub folder_id: Option<i64>,
}

impl NewDocument {
    /// Convenience constructor for a plain file in the default workspace.
    #[must_use]
    pub fn file(
        title: String,
        source_path: String,
        managed_path: String,
        source_hash: String,
        page_count: u32,
        status: DocumentStatus,
    ) -> Self {
        Self {
            title,
            source_path,
            managed_path,
            source_hash,
            page_count,
            status,
            workspace_id: 1,
            document_type: "FILE".to_owned(),
            document_metadata: "{}".to_owned(),
            folder_id: None,
        }
    }
}

/// A retrieved passage linked to its source page and relevance score.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchHit {
    /// Identifier of the matched chunk.
    pub chunk_id: ChunkId,
    /// Identifier of the parent document.
    pub document_id: DocumentId,
    /// One-indexed page number where the chunk originates.
    pub page_no: PageNumber,
    /// Chunk text content.
    pub text: String,
    /// Higher is better (BM25 negated rank, cosine similarity, or RRF score).
    pub score: f64,
}

/// Role of a participant in a local discussion session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageRole {
    /// Question or prompt written by the user.
    User,
    /// Response generated from retrieved sources.
    Assistant,
}

impl MessageRole {
    const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }

    fn from_str(value: &str) -> Result<Self, CoreError> {
        match value {
            "user" => Ok(Self::User),
            "assistant" => Ok(Self::Assistant),
            other => Err(CoreError::InvalidData(format!("unknown message role: {other}"))),
        }
    }
}

/// A persisted discussion session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    /// Unique identifier of the session.
    pub id: SessionId,
    /// Optional document bound to this session.
    pub document_id: Option<DocumentId>,
    /// Title of the session.
    pub title: String,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
    /// Unix timestamp (seconds) of last update.
    pub updated_at: i64,
    /// First message included in the model prompt history (context budget trimming).
    pub history_start_message_id: Option<i64>,
}

/// Citation attached to a persisted assistant message.
#[derive(Debug, Clone, PartialEq)]
pub struct CitationRecord {
    /// Identifier of the cited chunk.
    pub chunk_id: ChunkId,
    /// Parent document identifier (resolved when reading citations).
    pub document_id: Option<DocumentId>,
    /// One-indexed page number of the cited chunk.
    pub page_no: PageNumber,
    /// One-indexed rank among citations for this message.
    pub rank: u32,
    /// Retrieval score associated with this citation.
    pub score: f64,
}

/// A persisted message in a discussion session.
#[derive(Debug, Clone, PartialEq)]
pub struct MessageRecord {
    /// Unique identifier of the message.
    pub id: i64,
    /// Parent session identifier.
    pub session_id: SessionId,
    /// Author role.
    pub role: MessageRole,
    /// Message text content.
    pub content: String,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
    /// Verifiable source citations linked to this message.
    pub citations: Vec<CitationRecord>,
}

/// Kind of persisted user note or Studio artifact.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoteKind {
    /// Free-form user note.
    Note,
    /// Generated revision quiz.
    Quiz,
    /// Generated revision sheet / report.
    Report,
    /// Generated mind map outline.
    MindMap,
    /// Generated spoken-revision script.
    Podcast,
}

impl NoteKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Quiz => "quiz",
            Self::Report => "report",
            Self::MindMap => "mindmap",
            Self::Podcast => "podcast",
        }
    }

    fn from_str(value: &str) -> Result<Self, CoreError> {
        match value {
            "note" => Ok(Self::Note),
            "quiz" => Ok(Self::Quiz),
            "report" => Ok(Self::Report),
            "mindmap" => Ok(Self::MindMap),
            "podcast" => Ok(Self::Podcast),
            other => Err(CoreError::InvalidData(format!("unknown note kind: {other}"))),
        }
    }
}

/// Lifecycle of a Studio job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactStatus {
    /// Queued, not started yet.
    Pending,
    /// Generation running in the background worker.
    Processing,
    /// Content ready.
    Ready,
    /// Generation failed (see `error_message`).
    Failed,
    /// Cancelled by the user before completion.
    Cancelled,
}

impl ArtifactStatus {
    /// Stable string stored in SQLite and exposed to the UI.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Processing => "processing",
            Self::Ready => "ready",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    fn from_str(value: &str) -> Result<Self, CoreError> {
        match value {
            "pending" => Ok(Self::Pending),
            "processing" => Ok(Self::Processing),
            "ready" => Ok(Self::Ready),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(CoreError::InvalidData(format!(
                "unknown artifact status: {other}"
            ))),
        }
    }
}

/// A persisted Studio artifact (one job, possibly several generations).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArtifactRecord {
    /// Unique identifier.
    pub id: i64,
    /// Primary source document, if any.
    pub document_id: Option<DocumentId>,
    /// Studio format key (summary, docx, quiz, …).
    pub format: String,
    /// Current job status.
    pub status: ArtifactStatus,
    /// Short title.
    pub title: String,
    /// Generated primary content (text/JSON/HTML source).
    pub content: String,
    /// 1 for the first generation, incremented on regenerate.
    pub generation: i64,
    /// JSON metadata: sources, prompt, options, model.
    pub metadata: String,
    /// Failure reason when `status == Failed`.
    pub error_message: Option<String>,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
    /// Unix timestamp (seconds) of last update.
    pub updated_at: i64,
}

/// A persisted note or Studio artifact linked optionally to a document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteRecord {
    /// Unique identifier of the note.
    pub id: i64,
    /// Optional document identifier.
    pub document_id: Option<DocumentId>,
    /// Note or Studio artifact kind.
    pub kind: NoteKind,
    /// Short title.
    pub title: String,
    /// Markdown or plain text body.
    pub content: String,
    /// Unix timestamp (seconds) of creation.
    pub created_at: i64,
}

/// Confidence level of retrieved passages before invoking a local LLM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetrievalConfidence {
    /// Strong lexical or hybrid match; safe to synthesize an answer.
    Confident,
    /// Weak match; warn the user that results are uncertain.
    Uncertain,
    /// No meaningful overlap; abstain early without calling the LLM.
    Insufficient,
}

/// Evaluates retrieval quality using query-to-passage lexical overlap to prevent hallucinations.
#[must_use]
pub fn assess_retrieval_confidence(query: &str, hits: &[SearchHit]) -> RetrievalConfidence {
    if hits.is_empty() {
        return RetrievalConfidence::Insufficient;
    }

    let query_terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|t| t.chars().count() >= 3)
        .collect();

    if query_terms.is_empty() {
        return RetrievalConfidence::Confident;
    }

    let mut max_overlap = 0_usize;
    for hit in hits {
        let lower = hit.text.to_lowercase();
        let overlap = query_terms.iter().filter(|t| lower.contains(t.as_str())).count();
        if overlap > max_overlap {
            max_overlap = overlap;
        }
    }

    if max_overlap == 0 && hits[0].score < 0.30 {
        RetrievalConfidence::Insufficient
    } else if max_overlap == 0 || (query_terms.len() >= 3 && max_overlap == 1 && hits[0].score < 0.025) {
        RetrievalConfidence::Uncertain
    } else {
        RetrievalConfidence::Confident
    }
}

/// SQLite-backed local store for documents, chunks, FTS5, embeddings, and sessions.
pub struct Store {
    conn: Connection,
}

impl Store {
    /// Opens (or creates) a persistent SQLite store at `path` and ensures the schema is ready.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if SQLite cannot open the file or initialize the schema.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    /// Opens an in-memory SQLite store, useful for unit tests.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if SQLite cannot initialize the in-memory database.
    pub fn open_in_memory() -> Result<Self, CoreError> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, CoreError> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA temp_store = MEMORY;
            ",
        )?;
        conn.execute_batch(SCHEMA_SQL)?;
        // Safe migration for databases created before `documents.icon` existed
        let _ = conn.execute("ALTER TABLE documents ADD COLUMN icon TEXT", []);
        for column in [
            "ALTER TABLE documents ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN document_type TEXT NOT NULL DEFAULT 'FILE'",
            "ALTER TABLE documents ADD COLUMN content_hash TEXT",
            "ALTER TABLE documents ADD COLUMN dedup_key TEXT",
            "ALTER TABLE documents ADD COLUMN document_metadata TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE documents ADD COLUMN folder_id INTEGER",
            "ALTER TABLE documents ADD COLUMN embedding_index_id INTEGER",
            "ALTER TABLE documents ADD COLUMN error_message TEXT",
            "ALTER TABLE chunk_embeddings ADD COLUMN embedding_index_id INTEGER",
        ] {
            let _ = conn.execute(column, []);
        }
        let _ = conn.execute(
            "UPDATE documents SET content_hash = source_hash, dedup_key = source_hash WHERE content_hash IS NULL",
            [],
        );
        let _ = conn.execute(
            "UPDATE embedding_indexes SET state = UPPER(state)",
            [],
        );
        let _ = conn.execute(
            "INSERT OR IGNORE INTO workspaces (id, name) VALUES (1, 'Bibliothèque par défaut')",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE sessions ADD COLUMN history_start_message_id INTEGER",
            [],
        );
        Ok(Self { conn })
    }

    /// Lists all documents in the local library, ordered from newest to oldest.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidData`] if reading fails.
    pub fn documents(&self) -> Result<Vec<DocumentRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, source_path, managed_path, source_hash, page_count, status, icon, created_at, workspace_id, document_type, COALESCE(content_hash, source_hash), dedup_key, document_metadata, folder_id, embedding_index_id, error_message
             FROM documents
             ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], map_document_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Fetches a single document by its identifier.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidData`] if reading fails.
    pub fn document(&self, id: DocumentId) -> Result<Option<DocumentRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, source_path, managed_path, source_hash, page_count, status, icon, created_at, workspace_id, document_type, COALESCE(content_hash, source_hash), dedup_key, document_metadata, folder_id, embedding_index_id, error_message
             FROM documents
             WHERE id = ?1",
        )?;
        stmt.query_row([id.get()], map_document_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Returns stored chunks for a document in reading order, up to `limit`.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidPageNumber`] if reading fails.
    pub fn document_chunks(
        &self,
        document_id: DocumentId,
        limit: usize,
    ) -> Result<Vec<(ChunkId, PageNumber, String)>, CoreError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, page_no, text
             FROM chunks
             WHERE document_id = ?1
             ORDER BY page_no ASC, ordinal ASC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![document_id.get(), limit_i64], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, u32>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, page_no, text) = row?;
            out.push((ChunkId::new(id), PageNumber::new(page_no)?, text));
        }
        Ok(out)
    }

    /// Atomically inserts a document, its extracted pages, and its text chunks.
    ///
    /// Returns the created [`DocumentId`] along with the assigned [`ChunkId`]s in insertion order.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the transaction fails.
    pub fn insert_document(
        &mut self,
        doc: &NewDocument,
        pages: &[ExtractedPage],
        chunks: &[ChunkDraft],
        poor_text_threshold_chars: usize,
    ) -> Result<(DocumentId, Vec<ChunkId>), CoreError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO documents (title, source_path, managed_path, source_hash, page_count, status, workspace_id, document_type, content_hash, dedup_key, document_metadata, folder_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?4, ?4, ?9, ?10)",
            params![
                doc.title,
                doc.source_path,
                doc.managed_path,
                doc.source_hash,
                doc.page_count,
                doc.status.as_str(),
                doc.workspace_id,
                doc.document_type,
                doc.document_metadata,
                doc.folder_id,
            ],
        )?;
        let doc_id = DocumentId::new(tx.last_insert_rowid());

        {
            let mut page_stmt = tx.prepare(
                "INSERT INTO pages (document_id, page_no, text, is_poor_text)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for page in pages {
                let is_poor = page.text.trim().chars().count() < poor_text_threshold_chars;
                page_stmt.execute(params![
                    doc_id.get(),
                    page.page_no.get(),
                    page.text,
                    i32::from(is_poor),
                ])?;
            }
        }

        let mut chunk_ids = Vec::with_capacity(chunks.len());
        {
            let mut chunk_stmt = tx.prepare(
                "INSERT INTO chunks (document_id, page_no, ordinal, text)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for chunk in chunks {
                chunk_stmt.execute(params![
                    doc_id.get(),
                    chunk.page_no.get(),
                    chunk.ordinal,
                    chunk.text,
                ])?;
                chunk_ids.push(ChunkId::new(tx.last_insert_rowid()));
            }
        }

        tx.commit()?;
        Ok((doc_id, chunk_ids))
    }

    /// Stores or updates dense vector embeddings for a batch of chunks.
    ///
    /// Vectors are normalized before storage so cosine similarity reduces to a dot product.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidData`] on empty or mismatched dimensions, or [`CoreError::Database`].
    pub fn upsert_chunk_embeddings(
        &mut self,
        model: &str,
        embedding_index_id: Option<i64>,
        embeddings: &[(ChunkId, Vec<f32>)],
    ) -> Result<(), CoreError> {
        let Some((_, first)) = embeddings.first() else {
            return Ok(());
        };
        let dims = first.len();
        if dims == 0 {
            return Err(CoreError::InvalidData("embedding vector cannot be empty".to_owned()));
        }

        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO chunk_embeddings (chunk_id, model, dims, vector, embedding_index_id)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(chunk_id) DO UPDATE SET
                    model = excluded.model,
                    dims = excluded.dims,
                    vector = excluded.vector,
                    embedding_index_id = excluded.embedding_index_id",
            )?;
            let dims_i64 = i64::try_from(dims)
                .map_err(|_| CoreError::InvalidData("embedding dims overflow".to_owned()))?;

            for (chunk_id, vec) in embeddings {
                if vec.len() != dims {
                    return Err(CoreError::InvalidData(format!(
                        "mismatched embedding dimensions: expected {dims}, got {}",
                        vec.len()
                    )));
                }
                let normalized = normalize_l2(vec);
                let blob = encode_f32_slice(&normalized);
                stmt.execute(params![
                    chunk_id.get(),
                    model,
                    dims_i64,
                    blob,
                    embedding_index_id
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Performs lexical BM25 search via SQLite FTS5, optionally scoped to `document_ids`.
    ///
    /// An empty `document_ids` slice searches across all documents in the library.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidPageNumber`] if reading fails.
    pub fn search_bm25(
        &self,
        document_ids: &[DocumentId],
        query: &str,
        limit: usize,
    ) -> Result<Vec<SearchHit>, CoreError> {
        let Some(fts_query) = build_fts5_query(query) else {
            return Ok(Vec::new());
        };
        if limit == 0 {
            return Ok(Vec::new());
        }

        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut hits = Vec::new();

        if document_ids.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT c.id, c.document_id, c.page_no, c.text, -bm25(chunks_fts) AS score
                 FROM chunks_fts
                 JOIN chunks c ON c.id = chunks_fts.rowid
                 WHERE chunks_fts MATCH ?1
                 ORDER BY score DESC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![fts_query, limit_i64], map_hit_row)?;
            for row in rows {
                hits.push(row?);
            }
        } else {
            let placeholders = sql_placeholders(2, document_ids.len());
            let limit_idx = 2 + document_ids.len();
            let sql = format!(
                "SELECT c.id, c.document_id, c.page_no, c.text, -bm25(chunks_fts) AS score
                 FROM chunks_fts
                 JOIN chunks c ON c.id = chunks_fts.rowid
                 WHERE chunks_fts MATCH ?1 AND c.document_id IN ({placeholders})
                 ORDER BY score DESC
                 LIMIT ?{limit_idx}"
            );
            let mut stmt = self.conn.prepare(&sql)?;
            let mut bound: Vec<rusqlite::types::Value> = Vec::with_capacity(limit_idx);
            bound.push(fts_query.into());
            for id in document_ids {
                bound.push(id.get().into());
            }
            bound.push(limit_i64.into());
            let rows = stmt.query_map(rusqlite::params_from_iter(bound), map_hit_row)?;
            for row in rows {
                hits.push(row?);
            }
        }

        Ok(hits)
    }

    /// Performs exact cosine similarity search over stored chunk embeddings, pre-filtered by `document_ids`.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidData`] if `query_embedding` is empty, or [`CoreError::Database`].
    pub fn search_vector(
        &self,
        document_ids: &[DocumentId],
        query_embedding: &[f32],
        limit: usize,
    ) -> Result<Vec<SearchHit>, CoreError> {
        if query_embedding.is_empty() {
            return Err(CoreError::InvalidData("query embedding cannot be empty".to_owned()));
        }
        if limit == 0 {
            return Ok(Vec::new());
        }

        let query_norm = normalize_l2(query_embedding);
        let mut scored = Vec::new();

        let (sql, bound): (String, Vec<rusqlite::types::Value>) = if document_ids.is_empty() {
            (
                "SELECT c.id, c.document_id, c.page_no, c.text, e.dims, e.vector
                 FROM chunk_embeddings e
                 JOIN chunks c ON c.id = e.chunk_id"
                    .to_owned(),
                Vec::new(),
            )
        } else {
            let placeholders = sql_placeholders(1, document_ids.len());
            (
                format!(
                    "SELECT c.id, c.document_id, c.page_no, c.text, e.dims, e.vector
                     FROM chunk_embeddings e
                     JOIN chunks c ON c.id = e.chunk_id
                     WHERE c.document_id IN ({placeholders})"
                ),
                document_ids.iter().map(|id| id.get().into()).collect(),
            )
        };

        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(bound))?;

        while let Some(row) = rows.next()? {
            let dims: usize = row.get::<_, i64>(4).and_then(|v| {
                usize::try_from(v).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(4, v))
            })?;
            if dims != query_norm.len() {
                continue;
            }
            let blob: Vec<u8> = row.get(5)?;
            let score = dot_product_blob(&query_norm, &blob);
            scored.push(SearchHit {
                chunk_id: ChunkId::new(row.get(0)?),
                document_id: DocumentId::new(row.get(1)?),
                page_no: PageNumber::new(row.get(2)?)?,
                text: row.get(3)?,
                score,
            });
        }

        scored.sort_by(|a, b| b.score.total_cmp(&a.score));
        scored.truncate(limit);
        Ok(scored)
    }

    /// Combines BM25 lexical search and dense vector search using Reciprocal Rank Fusion (RRF).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError`] if either underlying search fails.
    pub fn search_hybrid(
        &self,
        document_ids: &[DocumentId],
        query: &str,
        query_embedding: &[f32],
        limit: usize,
    ) -> Result<Vec<SearchHit>, CoreError> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        const RRF_K: f64 = 60.0;
        let candidate_limit = limit.saturating_mul(4).max(20);
        let bm25_hits = self.search_bm25(document_ids, query, candidate_limit)?;
        let vector_hits = self.search_vector(document_ids, query_embedding, candidate_limit)?;

        let mut fused: HashMap<ChunkId, SearchHit> = HashMap::new();
        for (rank, hit) in bm25_hits.into_iter().enumerate() {
            let rrf = 1.0 / (RRF_K + (rank + 1) as f64);
            fused
                .entry(hit.chunk_id)
                .and_modify(|existing| existing.score += rrf)
                .or_insert(SearchHit { score: rrf, ..hit });
        }
        for (rank, hit) in vector_hits.into_iter().enumerate() {
            let rrf = 1.0 / (RRF_K + (rank + 1) as f64);
            fused
                .entry(hit.chunk_id)
                .and_modify(|existing| existing.score += rrf)
                .or_insert(SearchHit { score: rrf, ..hit });
        }

        let mut results: Vec<SearchHit> = fused.into_values().collect();
        results.sort_by(|a, b| b.score.total_cmp(&a.score));
        results.truncate(limit);
        Ok(results)
    }

    /// Creates a new discussion session, optionally bound to a document.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if insertion fails.
    pub fn create_session(
        &self,
        document_id: Option<DocumentId>,
        title: &str,
    ) -> Result<SessionRecord, CoreError> {
        self.conn.execute(
            "INSERT INTO sessions (document_id, title) VALUES (?1, ?2)",
            params![document_id.map(DocumentId::get), title],
        )?;
        let id = SessionId::new(self.conn.last_insert_rowid());
        self.session(id)?
            .ok_or_else(|| CoreError::InvalidData("created session could not be read back".to_owned()))
    }

    /// Fetches a single discussion session by ID.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn session(&self, id: SessionId) -> Result<Option<SessionRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, document_id, title, created_at, updated_at, history_start_message_id
             FROM sessions
             WHERE id = ?1",
        )?;
        stmt.query_row([id.get()], map_session_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Lists discussion sessions, optionally filtered by document, ordered by most recently updated.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn sessions(&self, document_id: Option<DocumentId>) -> Result<Vec<SessionRecord>, CoreError> {
        let mut out = Vec::new();
        match document_id {
            Some(doc_id) => {
                let mut stmt = self.conn.prepare(
                    "SELECT id, document_id, title, created_at, updated_at, history_start_message_id
                     FROM sessions
                     WHERE document_id = ?1
                     ORDER BY updated_at DESC, id DESC",
                )?;
                let rows = stmt.query_map([doc_id.get()], map_session_row)?;
                for row in rows {
                    out.push(row?);
                }
            }
            None => {
                let mut stmt = self.conn.prepare(
                    "SELECT id, document_id, title, created_at, updated_at, history_start_message_id
                     FROM sessions
                     ORDER BY updated_at DESC, id DESC",
                )?;
                let rows = stmt.query_map([], map_session_row)?;
                for row in rows {
                    out.push(row?);
                }
            }
        }
        Ok(out)
    }

    /// Appends a message (and its optional source citations) to a session atomically.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the transaction fails.
    pub fn add_message(
        &mut self,
        session_id: SessionId,
        role: MessageRole,
        content: &str,
        citations: &[CitationRecord],
    ) -> Result<i64, CoreError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO messages (session_id, role, content) VALUES (?1, ?2, ?3)",
            params![session_id.get(), role.as_str(), content],
        )?;
        let message_id = tx.last_insert_rowid();

        if !citations.is_empty() {
            let mut cit_stmt = tx.prepare(
                "INSERT INTO message_citations (message_id, chunk_id, page_no, rank, score)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for citation in citations {
                cit_stmt.execute(params![
                    message_id,
                    citation.chunk_id.get(),
                    citation.page_no.get(),
                    citation.rank,
                    citation.score,
                ])?;
            }
        }

        tx.execute(
            "UPDATE sessions SET updated_at = unixepoch() WHERE id = ?1",
            [session_id.get()],
        )?;
        tx.commit()?;
        Ok(message_id)
    }

    /// Replaces the content (and citations) of an existing message atomically.
    /// Used to fill the optimistic empty assistant message once streaming ends.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the transaction fails, or
    /// [`CoreError::InvalidData`] if no such message exists.
    pub fn update_message(
        &mut self,
        message_id: i64,
        content: &str,
        citations: &[CitationRecord],
    ) -> Result<(), CoreError> {
        let tx = self.conn.transaction()?;
        let changed = tx.execute(
            "UPDATE messages SET content = ?1 WHERE id = ?2",
            params![content, message_id],
        )?;
        if changed == 0 {
            return Err(CoreError::InvalidData(format!(
                "message introuvable: {message_id}"
            )));
        }
        tx.execute(
            "DELETE FROM message_citations WHERE message_id = ?1",
            [message_id],
        )?;
        if !citations.is_empty() {
            let mut cit_stmt = tx.prepare(
                "INSERT INTO message_citations (message_id, chunk_id, page_no, rank, score)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for citation in citations {
                cit_stmt.execute(params![
                    message_id,
                    citation.chunk_id.get(),
                    citation.page_no.get(),
                    citation.rank,
                    citation.score,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Persists where the prompt history starts (context-budget trimming).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn set_history_start(
        &self,
        session_id: SessionId,
        history_start_message_id: Option<i64>,
    ) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE sessions SET history_start_message_id = ?1 WHERE id = ?2",
            params![history_start_message_id, session_id.get()],
        )?;
        Ok(())
    }

    /// Returns all messages in a session in chronological order, including citations.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`], [`CoreError::InvalidData`], or [`CoreError::InvalidPageNumber`].
    pub fn messages(&self, session_id: SessionId) -> Result<Vec<MessageRecord>, CoreError> {
        let mut msg_stmt = self.conn.prepare(
            "SELECT id, session_id, role, content, created_at
             FROM messages
             WHERE session_id = ?1
             ORDER BY id ASC",
        )?;
        let mut cit_stmt = self.conn.prepare(
            "SELECT mc.chunk_id, c.document_id, mc.page_no, mc.rank, mc.score
             FROM message_citations mc
             JOIN chunks c ON c.id = mc.chunk_id
             WHERE mc.message_id = ?1
             ORDER BY mc.rank ASC",
        )?;

        let msg_rows = msg_stmt.query_map([session_id.get()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;

        let mut messages = Vec::new();
        for row in msg_rows {
            let (id, sess_id, role_str, content, created_at) = row?;
            let role = MessageRole::from_str(&role_str)?;

            let cit_rows = cit_stmt.query_map([id], |c_row| {
                Ok((
                    c_row.get::<_, i64>(0)?,
                    c_row.get::<_, i64>(1)?,
                    c_row.get::<_, u32>(2)?,
                    c_row.get::<_, u32>(3)?,
                    c_row.get::<_, f64>(4)?,
                ))
            })?;
            let mut citations = Vec::new();
            for c_row in cit_rows {
                let (chunk_id, doc_id, page_no, rank, score) = c_row?;
                citations.push(CitationRecord {
                    chunk_id: ChunkId::new(chunk_id),
                    document_id: Some(DocumentId::new(doc_id)),
                    page_no: PageNumber::new(page_no)?,
                    rank,
                    score,
                });
            }

            messages.push(MessageRecord {
                id,
                session_id: SessionId::new(sess_id),
                role,
                content,
                created_at,
                citations,
            });
        }

        Ok(messages)
    }

    /// Deletes a discussion session and its message history.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails.
    pub fn delete_session(&self, session_id: SessionId) -> Result<(), CoreError> {
        self.conn
            .execute("DELETE FROM sessions WHERE id = ?1", [session_id.get()])?;
        Ok(())
    }

    /// Renames a discussion session.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn rename_session(&self, session_id: SessionId, title: &str) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE sessions SET title = ?1, updated_at = unixepoch() WHERE id = ?2",
            params![title, session_id.get()],
        )?;
        Ok(())
    }

    /// Renames an indexed document.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn rename_document(&self, document_id: DocumentId, title: &str) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET title = ?1 WHERE id = ?2",
            params![title, document_id.get()],
        )?;
        Ok(())
    }

    /// Updates the custom icon or emoji for an indexed document.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn set_document_icon(&self, document_id: DocumentId, icon: &str) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET icon = ?1 WHERE id = ?2",
            params![icon, document_id.get()],
        )?;
        Ok(())
    }

    /// Reads all persisted application settings as a key-value map.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn get_settings(&self) -> Result<HashMap<String, String>, CoreError> {
        let mut stmt = self.conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut map = HashMap::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(k, v);
        }
        Ok(map)
    }

    /// Persists a single application setting in SQLite.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if writing fails.
    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), CoreError> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// Removes a single application setting from SQLite.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deleting fails.
    pub fn delete_setting(&self, key: &str) -> Result<(), CoreError> {
        self.conn
            .execute("DELETE FROM settings WHERE key = ?1", params![key])?;
        Ok(())
    }

    /// Finds a document by its deduplication key within a workspace.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn document_by_dedup_key(
        &self,
        workspace_id: i64,
        dedup_key: &str,
    ) -> Result<Option<DocumentRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, source_path, managed_path, source_hash, page_count, status, icon, created_at, workspace_id, document_type, COALESCE(content_hash, source_hash), dedup_key, document_metadata, folder_id, embedding_index_id, error_message
             FROM documents WHERE workspace_id = ?1 AND dedup_key = ?2",
        )?;
        stmt.query_row(params![workspace_id, dedup_key], map_document_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Updates a document's indexing status (and optional failure reason).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn update_document_status(
        &self,
        document_id: DocumentId,
        status: DocumentStatus,
        error_message: Option<&str>,
    ) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET status = ?1, error_message = ?2 WHERE id = ?3",
            params![status.as_str(), error_message, document_id.get()],
        )?;
        Ok(())
    }

    /// Lists workspaces ordered by creation.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn workspaces(&self) -> Result<Vec<WorkspaceRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, created_at, updated_at FROM workspaces ORDER BY id ASC",
        )?;
        let rows = stmt.query_map([], map_workspace_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Creates a workspace.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if insertion fails, or [`CoreError::InvalidData`] if the name is blank.
    pub fn create_workspace(&self, name: &str) -> Result<WorkspaceRecord, CoreError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidData(
                "le nom du workspace ne peut pas être vide".to_owned(),
            ));
        }
        self.conn.execute(
            "INSERT INTO workspaces (name) VALUES (?1)",
            params![trimmed],
        )?;
        let id = self.conn.last_insert_rowid();
        self.workspace(id)?
            .ok_or_else(|| CoreError::InvalidData("workspace could not be read back".to_owned()))
    }

    /// Fetches one workspace by ID.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn workspace(&self, id: i64) -> Result<Option<WorkspaceRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, created_at, updated_at FROM workspaces WHERE id = ?1",
        )?;
        stmt.query_row([id], map_workspace_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Renames a workspace.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails, or [`CoreError::InvalidData`] if the name is blank.
    pub fn rename_workspace(&self, id: i64, name: &str) -> Result<(), CoreError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidData(
                "le nom du workspace ne peut pas être vide".to_owned(),
            ));
        }
        self.conn.execute(
            "UPDATE workspaces SET name = ?1, updated_at = unixepoch() WHERE id = ?2",
            params![trimmed, id],
        )?;
        Ok(())
    }

    /// Deletes a workspace and its documents (sessions follow their documents by cascade).
    /// Returns the managed PDF paths so the caller can remove the files.
    /// The default workspace (id 1) cannot be deleted.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails, or [`CoreError::InvalidData`] for the default workspace.
    pub fn delete_workspace(&self, id: i64) -> Result<Vec<String>, CoreError> {
        if id == 1 {
            return Err(CoreError::InvalidData(
                "le workspace par défaut ne peut pas être supprimé".to_owned(),
            ));
        }
        let mut stmt = self.conn.prepare(
            "SELECT managed_path FROM documents WHERE workspace_id = ?1",
        )?;
        let rows = stmt.query_map([id], |row| row.get::<_, String>(0))?;
        let mut paths = Vec::new();
        for row in rows {
            paths.push(row?);
        }
        self.conn
            .execute("DELETE FROM documents WHERE workspace_id = ?1", [id])?;
        self.conn
            .execute("DELETE FROM workspaces WHERE id = ?1", [id])?;
        Ok(paths)
    }

    /// Lists folders of a workspace, parents first then name.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn folders(&self, workspace_id: i64) -> Result<Vec<FolderRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, workspace_id, parent_id, name, created_at
             FROM library_folders WHERE workspace_id = ?1
             ORDER BY parent_id IS NOT NULL, name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([workspace_id], map_folder_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Creates a folder at the workspace root or under `parent_id`.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidData`] if the name is blank.
    pub fn create_folder(
        &self,
        workspace_id: i64,
        name: &str,
        parent_id: Option<i64>,
    ) -> Result<FolderRecord, CoreError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidData(
                "le nom du dossier ne peut pas être vide".to_owned(),
            ));
        }
        if self.workspace(workspace_id)?.is_none() {
            return Err(CoreError::InvalidData(format!(
                "workspace introuvable : {workspace_id}"
            )));
        }
        self.conn.execute(
            "INSERT INTO library_folders (workspace_id, parent_id, name) VALUES (?1, ?2, ?3)",
            params![workspace_id, parent_id, trimmed],
        )?;
        let id = self.conn.last_insert_rowid();
        self.folder(id)?
            .ok_or_else(|| CoreError::InvalidData("dossier could not be read back".to_owned()))
    }

    /// Fetches one folder.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn folder(&self, id: i64) -> Result<Option<FolderRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, workspace_id, parent_id, name, created_at FROM library_folders WHERE id = ?1",
        )?;
        stmt.query_row([id], map_folder_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Renames a folder.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidData`] if the name is blank.
    pub fn rename_folder(&self, id: i64, name: &str) -> Result<(), CoreError> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidData(
                "le nom du dossier ne peut pas être vide".to_owned(),
            ));
        }
        self.conn.execute(
            "UPDATE library_folders SET name = ?1 WHERE id = ?2",
            params![trimmed, id],
        )?;
        Ok(())
    }

    /// Deletes a folder. Documents inside are moved to the workspace root.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn delete_folder(&self, id: i64) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET folder_id = NULL WHERE folder_id = ?1",
            [id],
        )?;
        self.conn
            .execute("UPDATE library_folders SET parent_id = NULL WHERE parent_id = ?1", [id])?;
        self.conn
            .execute("DELETE FROM library_folders WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Moves a folder under `parent_id` (`None` = workspace root). Refuses cycles.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidData`] if the parent is missing or would create a cycle.
    pub fn set_folder_parent(&self, id: i64, parent_id: Option<i64>) -> Result<(), CoreError> {
        if Some(id) == parent_id {
            return Err(CoreError::InvalidData(
                "un dossier ne peut pas être son propre parent".to_owned(),
            ));
        }
        if let Some(pid) = parent_id {
            if self.folder(pid)?.is_none() {
                return Err(CoreError::InvalidData(format!("dossier parent introuvable : {pid}")));
            }
            let mut cursor = Some(pid);
            let mut guard = 0_u8;
            while let Some(current) = cursor {
                if current == id {
                    return Err(CoreError::InvalidData(
                        "ce déplacement créerait une boucle de dossiers".to_owned(),
                    ));
                }
                cursor = self.folder(current)?.and_then(|folder| folder.parent_id);
                guard = guard.saturating_add(1);
                if guard > 64 {
                    break;
                }
            }
        }
        self.conn.execute(
            "UPDATE library_folders SET parent_id = ?1 WHERE id = ?2",
            params![parent_id, id],
        )?;
        Ok(())
    }

    /// Moves a document to a folder (`None` = workspace root).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn set_document_folder(
        &self,
        document_id: DocumentId,
        folder_id: Option<i64>,
    ) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET folder_id = ?1 WHERE id = ?2",
            params![folder_id, document_id.get()],
        )?;
        Ok(())
    }

    /// Records an active embedding index spec, retiring the previous active one when it changes.
    /// Reuses the current active index when the spec and vector table are unchanged.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if insertion fails.
    pub fn set_active_embedding_spec(
        &self,
        spec_json: &str,
        vector_table: &str,
    ) -> Result<EmbeddingIndexRecord, CoreError> {
        if let Some(active) = self.active_embedding_index()? {
            if active.spec == spec_json && active.vector_table == vector_table {
                return Ok(active);
            }
        }
        self.conn.execute(
            "UPDATE embedding_indexes SET state = 'RETIRED' WHERE state = 'ACTIVE'",
            [],
        )?;
        self.conn.execute(
            "INSERT INTO embedding_indexes (spec, vector_table, state) VALUES (?1, ?2, 'ACTIVE')",
            params![spec_json, vector_table],
        )?;
        let id = self.conn.last_insert_rowid();
        let created_at = self.conn.query_row(
            "SELECT created_at FROM embedding_indexes WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?;
        Ok(EmbeddingIndexRecord {
            id,
            spec: spec_json.to_owned(),
            vector_table: vector_table.to_owned(),
            state: "ACTIVE".to_owned(),
            created_at,
        })
    }

    /// Returns the active embedding index, if one was ever recorded.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn active_embedding_index(&self) -> Result<Option<EmbeddingIndexRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, spec, vector_table, state, created_at FROM embedding_indexes WHERE state = 'ACTIVE' ORDER BY id DESC LIMIT 1",
        )?;
        stmt.query_row([], |row| {
            Ok(EmbeddingIndexRecord {
                id: row.get(0)?,
                spec: row.get(1)?,
                vector_table: row.get(2)?,
                state: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .optional()
        .map_err(CoreError::from)
    }

    /// Links a document to the embedding index it was vectorized into.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn set_document_embedding_index(
        &self,
        document_id: DocumentId,
        embedding_index_id: i64,
    ) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE documents SET embedding_index_id = ?1 WHERE id = ?2",
            params![embedding_index_id, document_id.get()],
        )?;
        Ok(())
    }

    /// Deletes a document and all its cascaded pages, chunks, embeddings, sessions, and notes.
    /// Refused while indexing is pending/processing. Returns the managed PDF path so the caller can remove the file.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails, or [`CoreError::InvalidData`] if indexing is in progress.
    pub fn delete_document(&self, document_id: DocumentId) -> Result<Option<String>, CoreError> {
        let existing = self.document(document_id)?;
        if let Some(doc) = &existing {
            if matches!(doc.status, DocumentStatus::Pending | DocumentStatus::Processing) {
                return Err(CoreError::InvalidData(
                    "document en cours d'indexation : suppression refusée".to_owned(),
                ));
            }
        }
        let managed = existing.map(|doc| doc.managed_path);
        if managed.is_some() {
            self.conn
                .execute("DELETE FROM documents WHERE id = ?1", [document_id.get()])?;
        }
        Ok(managed)
    }

    /// Persists a user note or generated Studio artifact.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidData`] if insertion fails.
    pub fn create_note(
        &self,
        document_id: Option<DocumentId>,
        kind: NoteKind,
        title: &str,
        content: &str,
    ) -> Result<NoteRecord, CoreError> {
        self.conn.execute(
            "INSERT INTO notes (document_id, kind, title, content) VALUES (?1, ?2, ?3, ?4)",
            params![
                document_id.map(DocumentId::get),
                kind.as_str(),
                title,
                content
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        let mut stmt = self.conn.prepare(
            "SELECT id, document_id, kind, title, content, created_at FROM notes WHERE id = ?1",
        )?;
        stmt.query_row([id], map_note_row).map_err(CoreError::from)
    }

    /// Lists saved notes and Studio artifacts, optionally scoped to one document.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] or [`CoreError::InvalidData`] if reading fails.
    pub fn notes(&self, document_id: Option<DocumentId>) -> Result<Vec<NoteRecord>, CoreError> {
        let mut out = Vec::new();
        match document_id {
            Some(doc_id) => {
                let mut stmt = self.conn.prepare(
                    "SELECT id, document_id, kind, title, content, created_at
                     FROM notes
                     WHERE document_id = ?1
                     ORDER BY id DESC",
                )?;
                let rows = stmt.query_map([doc_id.get()], map_note_row)?;
                for row in rows {
                    out.push(row?);
                }
            }
            None => {
                let mut stmt = self.conn.prepare(
                    "SELECT id, document_id, kind, title, content, created_at
                     FROM notes
                     ORDER BY id DESC",
                )?;
                let rows = stmt.query_map([], map_note_row)?;
                for row in rows {
                    out.push(row?);
                }
            }
        }
        Ok(out)
    }

    /// Deletes a saved note or Studio artifact.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails.
    pub fn delete_note(&self, note_id: i64) -> Result<(), CoreError> {
        self.conn.execute("DELETE FROM notes WHERE id = ?1", [note_id])?;
        Ok(())
    }

    /// Creates a Studio artifact in `pending` state, ready to be enqueued.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if insertion fails.
    pub fn create_artifact(
        &self,
        document_id: Option<DocumentId>,
        format: &str,
        title: &str,
        metadata: &str,
    ) -> Result<ArtifactRecord, CoreError> {
        self.conn.execute(
            "INSERT INTO artifacts (document_id, format, status, title, content, generation, metadata)
             VALUES (?1, ?2, 'pending', ?3, '', 1, ?4)",
            params![document_id.map(DocumentId::get), format, title, metadata],
        )?;
        let id = self.conn.last_insert_rowid();
        self.artifact(id)?
            .ok_or_else(|| CoreError::InvalidData("created artifact could not be read back".to_owned()))
    }

    /// Fetches one artifact by ID.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn artifact(&self, id: i64) -> Result<Option<ArtifactRecord>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, document_id, format, status, title, content, generation, metadata, error_message, created_at, updated_at
             FROM artifacts WHERE id = ?1",
        )?;
        stmt.query_row([id], map_artifact_row)
            .optional()
            .map_err(CoreError::from)
    }

    /// Lists artifacts, newest first, optionally scoped to one document.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn artifacts(&self, document_id: Option<DocumentId>) -> Result<Vec<ArtifactRecord>, CoreError> {
        let mut out = Vec::new();
        if let Some(doc_id) = document_id {
            let mut stmt = self.conn.prepare(
                "SELECT id, document_id, format, status, title, content, generation, metadata, error_message, created_at, updated_at
                 FROM artifacts WHERE document_id = ?1 ORDER BY id DESC",
            )?;
            let rows = stmt.query_map([doc_id.get()], map_artifact_row)?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let mut stmt = self.conn.prepare(
                "SELECT id, document_id, format, status, title, content, generation, metadata, error_message, created_at, updated_at
                 FROM artifacts ORDER BY id DESC",
            )?;
            let rows = stmt.query_map([], map_artifact_row)?;
            for row in rows {
                out.push(row?);
            }
        }
        Ok(out)
    }

    /// Updates status/content/error of an artifact after a job step.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails.
    pub fn update_artifact(
        &self,
        id: i64,
        status: ArtifactStatus,
        content: Option<&str>,
        error_message: Option<&str>,
    ) -> Result<(), CoreError> {
        self.conn.execute(
            "UPDATE artifacts SET status = ?1,
                content = COALESCE(?2, content),
                error_message = ?3,
                updated_at = unixepoch()
             WHERE id = ?4",
            params![status.as_str(), content, error_message, id],
        )?;
        Ok(())
    }

    /// Resets an artifact for a new generation (status pending, generation + 1).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if the update fails, or
    /// [`CoreError::InvalidData`] if the artifact does not exist.
    pub fn regenerate_artifact(&self, id: i64) -> Result<ArtifactRecord, CoreError> {
        let changed = self.conn.execute(
            "UPDATE artifacts SET status = 'pending', generation = generation + 1,
                error_message = NULL, updated_at = unixepoch()
             WHERE id = ?1",
            [id],
        )?;
        if changed == 0 {
            return Err(CoreError::InvalidData(format!(
                "artifact introuvable: {id}"
            )));
        }
        self.artifact(id)?
            .ok_or_else(|| CoreError::InvalidData("artifact could not be read back".to_owned()))
    }

    /// Deletes an artifact row.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails.
    pub fn delete_artifact(&self, id: i64) -> Result<(), CoreError> {
        self.conn.execute("DELETE FROM artifacts WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Fetches one chunk with its document and page (citation panel).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if reading fails.
    pub fn chunk(
        &self,
        chunk_id: ChunkId,
    ) -> Result<Option<(ChunkId, DocumentId, PageNumber, String)>, CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, document_id, page_no, text FROM chunks WHERE id = ?1",
        )?;
        stmt.query_row([chunk_id.get()], |row| {
            let page_no = PageNumber::new(row.get(2)?).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(
                    2,
                    rusqlite::types::Type::Integer,
                    Box::new(err),
                )
            })?;
            Ok((
                ChunkId::new(row.get(0)?),
                DocumentId::new(row.get(1)?),
                page_no,
                row.get(3)?,
            ))
        })
        .optional()
        .map_err(CoreError::from)
    }

    /// Deletes a message and, if it is an assistant reply, the user question right before it.
    /// Used by retry of the latest failed turn.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Database`] if deletion fails.
    pub fn delete_turn(&self, assistant_message_id: i64) -> Result<(), CoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT session_id FROM messages WHERE id = ?1 AND role = 'assistant'",
        )?;
        let session_id: Option<i64> = stmt
            .query_row([assistant_message_id], |row| row.get(0))
            .optional()?;
        let Some(session_id) = session_id else {
            return Err(CoreError::InvalidData(format!(
                "message assistant introuvable: {assistant_message_id}"
            )));
        };
        self.conn.execute(
            "DELETE FROM messages WHERE id = ?1 OR id = (
                SELECT id FROM messages WHERE session_id = ?2 AND role = 'user' AND id < ?1
                ORDER BY id DESC LIMIT 1
            )",
            params![assistant_message_id, session_id],
        )?;
        Ok(())
    }
}

fn map_document_row(row: &Row<'_>) -> rusqlite::Result<DocumentRecord> {
    let status_str: String = row.get(6)?;
    let status = DocumentStatus::from_str(&status_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(6, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(DocumentRecord {
        id: DocumentId::new(row.get(0)?),
        title: row.get(1)?,
        source_path: row.get(2)?,
        managed_path: row.get(3)?,
        source_hash: row.get(4)?,
        page_count: row.get(5)?,
        status,
        icon: row.get(7)?,
        created_at: row.get(8)?,
        workspace_id: row.get(9)?,
        document_type: row.get(10)?,
        content_hash: row.get(11)?,
        dedup_key: row.get(12)?,
        document_metadata: row.get(13)?,
        folder_id: row.get(14)?,
        embedding_index_id: row.get(15)?,
        error_message: row.get(16)?,
    })
}

fn map_folder_row(row: &Row<'_>) -> rusqlite::Result<FolderRecord> {
    Ok(FolderRecord {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        parent_id: row.get(2)?,
        name: row.get(3)?,
        created_at: row.get(4)?,
    })
}

fn map_workspace_row(row: &Row<'_>) -> rusqlite::Result<WorkspaceRecord> {
    Ok(WorkspaceRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

fn map_session_row(row: &Row<'_>) -> rusqlite::Result<SessionRecord> {
    Ok(SessionRecord {
        id: SessionId::new(row.get(0)?),
        document_id: row.get::<_, Option<i64>>(1)?.map(DocumentId::new),
        title: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        history_start_message_id: row.get(5)?,
    })
}

fn map_note_row(row: &Row<'_>) -> rusqlite::Result<NoteRecord> {
    let kind_str: String = row.get(2)?;
    let kind = NoteKind::from_str(&kind_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(NoteRecord {
        id: row.get(0)?,
        document_id: row.get::<_, Option<i64>>(1)?.map(DocumentId::new),
        kind,
        title: row.get(3)?,
        content: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn map_artifact_row(row: &Row<'_>) -> rusqlite::Result<ArtifactRecord> {
    let status_str: String = row.get(3)?;
    let status = ArtifactStatus::from_str(&status_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(ArtifactRecord {
        id: row.get(0)?,
        document_id: row.get::<_, Option<i64>>(1)?.map(DocumentId::new),
        format: row.get(2)?,
        status,
        title: row.get(4)?,
        content: row.get(5)?,
        generation: row.get(6)?,
        metadata: row.get(7)?,
        error_message: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn sql_placeholders(start_idx: usize, count: usize) -> String {
    (0..count)
        .map(|offset| format!("?{}", start_idx + offset))
        .collect::<Vec<_>>()
        .join(", ")
}

fn map_hit_row(row: &Row<'_>) -> rusqlite::Result<SearchHit> {
    let page_raw: u32 = row.get(2)?;
    let page_no = PageNumber::new(page_raw).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(2, rusqlite::types::Type::Integer, Box::new(err))
    })?;
    Ok(SearchHit {
        chunk_id: ChunkId::new(row.get(0)?),
        document_id: DocumentId::new(row.get(1)?),
        page_no,
        text: row.get(3)?,
        score: row.get(4)?,
    })
}

fn build_fts5_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
        .collect();

    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" OR "))
    }
}

fn normalize_l2(vec: &[f32]) -> Vec<f32> {
    let norm_sq: f64 = vec.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    let norm = norm_sq.sqrt();
    if norm == 0.0 {
        return vec.to_vec();
    }
    vec.iter().map(|&v| (f64::from(v) / norm) as f32).collect()
}

fn encode_f32_slice(vec: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vec.len() * 4);
    for &val in vec {
        bytes.extend_from_slice(&val.to_le_bytes());
    }
    bytes
}

fn dot_product_blob(query_norm: &[f32], blob: &[u8]) -> f64 {
    query_norm
        .iter()
        .zip(blob.chunks_exact(4))
        .map(|(&q, b)| {
            let val = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            f64::from(q) * f64::from(val)
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_doc() -> NewDocument {
        NewDocument::file(
            "Réseaux et Routage".to_owned(),
            "/tmp/reseaux.pdf".to_owned(),
            "/data/reseaux.pdf".to_owned(),
            "abc123".to_owned(),
            2,
            DocumentStatus::Indexed,
        )
    }

    #[test]
    fn inserts_document_searches_bm25_and_vectors_and_persists_sessions() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        let p1 = PageNumber::new(1)?;
        let p2 = PageNumber::new(2)?;

        let pages = vec![
            ExtractedPage {
                page_no: p1,
                text: "Le routage statique utilise des routes configurées manuellement.".to_owned(),
            },
            ExtractedPage {
                page_no: p2,
                text: "Le protocole OSPF calcule les plus courts chemins avec Dijkstra.".to_owned(),
            },
        ];
        let chunks = vec![
            ChunkDraft {
                page_no: p1,
                ordinal: 0,
                text: pages[0].text.clone(),
            },
            ChunkDraft {
                page_no: p2,
                ordinal: 0,
                text: pages[1].text.clone(),
            },
        ];

        let (doc_id, chunk_ids) = store.insert_document(&sample_doc(), &pages, &chunks, 10)?;
        assert_eq!(store.documents()?.len(), 1);
        assert_eq!(chunk_ids.len(), 2);

        // Diacritics-insensitive BM25 search ("configurees" matches "configurées")
        let bm25_hits = store.search_bm25(&[doc_id], "routes configurees ?", 5)?;
        assert_eq!(bm25_hits.len(), 1);
        assert_eq!(bm25_hits[0].page_no, p1);

        // Vector embeddings + hybrid search
        store.upsert_chunk_embeddings(
            "test-model",
            None,
            &[
                (chunk_ids[0], vec![1.0, 0.0, 0.0]),
                (chunk_ids[1], vec![0.0, 1.0, 0.0]),
            ],
        )?;

        let vec_hits = store.search_vector(&[doc_id], &[0.0, 0.9, 0.1], 2)?;
        assert_eq!(vec_hits[0].chunk_id, chunk_ids[1]);

        let hybrid_hits = store.search_hybrid(&[doc_id], "OSPF Dijkstra", &[0.0, 1.0, 0.0], 2)?;
        assert_eq!(hybrid_hits[0].chunk_id, chunk_ids[1]);
        assert_eq!(
            assess_retrieval_confidence("OSPF Dijkstra", &hybrid_hits),
            RetrievalConfidence::Confident
        );
        assert_eq!(
            assess_retrieval_confidence("recette de cuisine", &[]),
            RetrievalConfidence::Insufficient
        );

        let note = store.create_note(Some(doc_id), NoteKind::Quiz, "QCM OSPF", "1. ...")?;
        assert_eq!(store.notes(Some(doc_id))?.len(), 1);
        store.delete_note(note.id)?;
        assert!(store.notes(Some(doc_id))?.is_empty());

        store.set_document_icon(doc_id, "🧠")?;
        assert_eq!(store.document(doc_id)?.and_then(|d| d.icon).as_deref(), Some("🧠"));
        store.set_setting("theme", "light")?;
        assert_eq!(store.get_settings()?.get("theme").map(String::as_str), Some("light"));

        // Sessions & messages with citations
        let session = store.create_session(Some(doc_id), "Révision OSPF")?;
        store.add_message(session.id, MessageRole::User, "Comment fonctionne OSPF ?", &[])?;
        store.add_message(
            session.id,
            MessageRole::Assistant,
            "OSPF utilise l'algorithme de Dijkstra.",
            &[CitationRecord {
                chunk_id: chunk_ids[1],
                document_id: Some(doc_id),
                page_no: p2,
                rank: 1,
                score: hybrid_hits[0].score,
            }],
        )?;

        let messages = store.messages(session.id)?;
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].citations.len(), 1);
        assert_eq!(messages[1].citations[0].page_no, p2);

        Ok(())
    }

    #[test]
    fn update_message_and_history_start_roundtrip() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        let session = store.create_session(None, "Test update")?;
        assert_eq!(session.history_start_message_id, None);

        let user_id = store.add_message(session.id, MessageRole::User, "Question ?", &[])?;
        let assistant_id =
            store.add_message(session.id, MessageRole::Assistant, "", &[])?;
        store.update_message(assistant_id, "Réponse finale.", &[])?;
        store.set_history_start(session.id, Some(user_id))?;

        let reloaded = store
            .session(session.id)?
            .ok_or_else(|| CoreError::InvalidData("session introuvable".to_owned()))?;
        assert_eq!(reloaded.history_start_message_id, Some(user_id));

        let messages = store.messages(session.id)?;
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].id, assistant_id);
        assert_eq!(messages[1].content, "Réponse finale.");
        Ok(())
    }

    #[test]
    fn artifact_lifecycle_roundtrip() -> Result<(), CoreError> {
        let store = Store::open_in_memory()?;
        let created = store.create_artifact(None, "quiz", "Quiz", "{}")?;
        assert_eq!(created.status, ArtifactStatus::Pending);
        assert_eq!(created.generation, 1);

        store.update_artifact(
            created.id,
            ArtifactStatus::Ready,
            Some("{\"questions\":[]}"),
            None,
        )?;
        let regenerated = store.regenerate_artifact(created.id)?;
        assert_eq!(regenerated.status, ArtifactStatus::Pending);
        assert_eq!(regenerated.generation, 2);

        let listed = store.artifacts(None)?;
        assert_eq!(listed.len(), 1);
        store.delete_artifact(created.id)?;
        assert!(store.artifacts(None)?.is_empty());
        Ok(())
    }

    #[test]
    fn dedup_statuses_and_delete_guard_roundtrip() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        let p1 = PageNumber::new(1)?;
        let pages = vec![ExtractedPage {
            page_no: p1,
            text: "Réseaux et routage.".to_owned(),
        }];
        let chunks = vec![ChunkDraft {
            page_no: p1,
            ordinal: 0,
            text: "Réseaux et routage.".to_owned(),
        }];

        let (doc_id, _) = store.insert_document(&sample_doc(), &pages, &chunks, 5)?;
        let found = store
            .document_by_dedup_key(1, "abc123")?
            .ok_or_else(|| CoreError::InvalidData("document attendu".to_owned()))?;
        assert_eq!(found.id, doc_id);
        assert_eq!(found.workspace_id, 1);
        assert!(store.document_by_dedup_key(2, "abc123")?.is_none());

        store.update_document_status(doc_id, DocumentStatus::Pending, None)?;
        assert!(store.delete_document(doc_id).is_err());
        store.update_document_status(doc_id, DocumentStatus::Failed, Some("extraction impossible"))?;
        let failed = store
            .document(doc_id)?
            .ok_or_else(|| CoreError::InvalidData("document attendu".to_owned()))?;
        assert_eq!(failed.status, DocumentStatus::Failed);
        assert_eq!(failed.error_message.as_deref(), Some("extraction impossible"));

        let removed = store.delete_document(doc_id)?;
        assert_eq!(removed.as_deref(), Some("/data/reseaux.pdf"));
        assert!(store.document(doc_id)?.is_none());
        Ok(())
    }

    #[test]
    fn folders_crud_and_document_move() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        assert!(store.folders(1)?.is_empty());
        assert!(store.create_folder(1, "  ", None).is_err());
        let folder = store.create_folder(1, "  Droit  ", None)?;
        assert_eq!(folder.name, "Droit");
        store.rename_folder(folder.id, "Droit public")?;
        assert_eq!(
            store.folder(folder.id)?.map(|f| f.name),
            Some("Droit public".to_owned())
        );

        let (doc_id, _) = store.insert_document(&sample_doc(), &[], &[], 5)?;
        store.set_document_folder(doc_id, Some(folder.id))?;
        assert_eq!(store.document(doc_id)?.and_then(|d| d.folder_id), Some(folder.id));
        store.delete_folder(folder.id)?;
        assert!(store.folder(folder.id)?.is_none());
        assert_eq!(store.document(doc_id)?.and_then(|d| d.folder_id), None);

        let parent = store.create_folder(1, "Cours", None)?;
        let child = store.create_folder(1, "S1", Some(parent.id))?;
        assert_eq!(store.folder(child.id)?.and_then(|f| f.parent_id), Some(parent.id));
        assert!(store.set_folder_parent(parent.id, Some(child.id)).is_err());
        store.set_folder_parent(child.id, None)?;
        assert_eq!(store.folder(child.id)?.and_then(|f| f.parent_id), None);
        Ok(())
    }

    #[test]
    fn workspaces_crud_and_delete_roundtrip() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        let initial = store.workspaces()?;
        assert_eq!(initial.len(), 1);
        assert_eq!(initial[0].id, 1);
        assert!(store.create_workspace("   ").is_err());

        let created = store.create_workspace("  Révisions  ")?;
        assert_eq!(created.name, "Révisions");
        store.rename_workspace(created.id, "Examens")?;
        assert_eq!(
            store.workspace(created.id)?.map(|w| w.name),
            Some("Examens".to_owned())
        );

        let p1 = PageNumber::new(1)?;
        let pages = vec![ExtractedPage {
            page_no: p1,
            text: "Graphes.".to_owned(),
        }];
        let chunks = vec![ChunkDraft {
            page_no: p1,
            ordinal: 0,
            text: "Graphes.".to_owned(),
        }];
        let mut doc = sample_doc();
        doc.workspace_id = created.id;
        let (doc_id, _) = store.insert_document(&doc, &pages, &chunks, 5)?;
        let dup = store
            .document_by_dedup_key(created.id, "abc123")?
            .ok_or_else(|| CoreError::InvalidData("document attendu".to_owned()))?;
        assert_eq!(dup.id, doc_id);

        let removed_paths = store.delete_workspace(created.id)?;
        assert_eq!(removed_paths, vec!["/data/reseaux.pdf".to_owned()]);
        assert!(store.document(doc_id)?.is_none());
        assert!(store.workspace(created.id)?.is_none());
        assert!(store.delete_workspace(1).is_err());
        Ok(())
    }

    #[test]
    fn embedding_index_lifecycle_roundtrip() -> Result<(), CoreError> {
        let mut store = Store::open_in_memory()?;
        let first = store.set_active_embedding_spec("{\"id\":\"nomic\"}", "chunk_embeddings")?;
        assert_eq!(first.state, "ACTIVE");
        let reused = store.set_active_embedding_spec("{\"id\":\"nomic\"}", "chunk_embeddings")?;
        assert_eq!(reused.id, first.id);

        let second = store.set_active_embedding_spec("{\"id\":\"bge\"}", "chunk_embeddings")?;
        assert_ne!(second.id, first.id);
        let active = store
            .active_embedding_index()?
            .ok_or_else(|| CoreError::InvalidData("index actif attendu".to_owned()))?;
        assert_eq!(active.id, second.id);
        let retired_state: String = store.conn.query_row(
            "SELECT state FROM embedding_indexes WHERE id = ?1",
            [first.id],
            |row| row.get(0),
        )?;
        assert_eq!(retired_state, "RETIRED");

        let p1 = PageNumber::new(1)?;
        let pages = vec![ExtractedPage {
            page_no: p1,
            text: "Index.".to_owned(),
        }];
        let chunks = vec![ChunkDraft {
            page_no: p1,
            ordinal: 0,
            text: "Index.".to_owned(),
        }];
        let (doc_id, chunk_ids) = store.insert_document(&sample_doc(), &pages, &chunks, 5)?;
        store.set_document_embedding_index(doc_id, second.id)?;
        assert_eq!(
            store.document(doc_id)?.and_then(|d| d.embedding_index_id),
            Some(second.id)
        );
        store.upsert_chunk_embeddings(
            "bge",
            Some(second.id),
            &[(chunk_ids[0], vec![1.0, 0.0])],
        )?;
        let stored_index: Option<i64> = store.conn.query_row(
            "SELECT embedding_index_id FROM chunk_embeddings WHERE chunk_id = ?1",
            [chunk_ids[0].get()],
            |row| row.get(0),
        )?;
        assert_eq!(stored_index, Some(second.id));
        Ok(())
    }
}
