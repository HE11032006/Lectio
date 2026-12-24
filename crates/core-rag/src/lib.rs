//! Core local-RAG domain types and Phase 1 text processing.

pub mod chunk;
pub mod error;
pub mod ingest;
pub mod llm;
pub mod ocr;
pub mod onnx_embed;
pub mod pdf;
pub mod pdfium_backend;
pub mod rerank;
pub mod store;

pub use chunk::{chunk_page, ChunkConfig, ChunkDraft};
pub use error::CoreError;
pub use ingest::{
    ingest_pdf, ingest_pdf_in_workspace, ingest_pdf_in_workspace_cancellable, ingest_pdf_with_ocr,
    ingest_pdf_with_ocr_in_workspace, IngestReport,
};
pub use llm::{EmbedderSpec, LocalLlmClient, LocalLlmConfig, LocalModelInfo, StudioKind};
pub use onnx_embed::{
    discover_onnx_embedders, OnnxEmbedder, OnnxEmbedderInfo, BUNDLED_EMBEDDER_ID,
    BUNDLED_EMBEDDER_NAME,
};
pub use ocr::{OcrBackend, TesseractOcr};
pub use pdf::{ExtractedPage, PageNumber, PdfBackend};
pub use pdfium_backend::PdfiumBackend;
pub use rerank::rerank_hits;
pub use store::{
    assess_retrieval_confidence, ArtifactRecord, ArtifactStatus, ChunkId, CitationRecord,
    DocumentId, DocumentRecord,
    DocumentStatus, EmbeddingIndexRecord, FolderRecord, MessageRecord, MessageRole, NewDocument, NoteKind,
    NoteRecord, RetrievalConfidence, SearchHit, SessionId, SessionRecord, Store, WorkspaceRecord,
};
