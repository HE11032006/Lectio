//! Core local-RAG domain types and Phase 1 text processing.

pub mod chunk;
pub mod error;
pub mod ingest;
pub mod llm;
pub mod pdf;
pub mod pdfium_backend;
pub mod store;

pub use chunk::{chunk_page, ChunkConfig, ChunkDraft};
pub use error::CoreError;
pub use ingest::{ingest_pdf, IngestReport};
pub use llm::{LocalLlmClient, LocalLlmConfig, StudioKind};
pub use pdf::{ExtractedPage, PageNumber, PdfBackend};
pub use pdfium_backend::PdfiumBackend;
pub use store::{
    assess_retrieval_confidence, ChunkId, CitationRecord, DocumentId, DocumentRecord,
    DocumentStatus, MessageRecord, MessageRole, NewDocument, NoteKind, NoteRecord,
    RetrievalConfidence, SearchHit, SessionId, SessionRecord, Store,
};
