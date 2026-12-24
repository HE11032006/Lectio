//! Atomic PDF import, hashing, chunking, and persistence pipeline.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use crate::{
    chunk_page, ChunkConfig, CoreError, DocumentId, DocumentStatus, NewDocument, OcrBackend,
    PdfBackend, Store, TesseractOcr,
};

const DEFAULT_POOR_TEXT_THRESHOLD_CHARS: usize = 40;

/// Result of an atomic PDF import into the local library.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IngestReport {
    /// Assigned identifier in the SQLite store.
    pub document_id: DocumentId,
    /// Display title derived from the source filename.
    pub title: String,
    /// Total number of pages extracted.
    pub page_count: u32,
    /// Total number of chunks indexed.
    pub chunk_count: usize,
    /// Final indexing status.
    pub status: DocumentStatus,
}

/// Imports a PDF atomically into `library_dir` (default workspace), extracts text (with Tesseract
/// OCR fallback on scanned/poor-text pages when available), chunks pages, and indexes in `store`.
///
/// # Errors
///
/// Returns [`CoreError`] if reading, copying, extracting, or storing fails. Temporary files are
/// cleaned up on failure.
pub fn ingest_pdf(
    store: &mut Store,
    backend: &dyn PdfBackend,
    source_path: &Path,
    library_dir: &Path,
) -> Result<IngestReport, CoreError> {
    ingest_pdf_in_workspace(store, backend, source_path, library_dir, 1)
}

/// Imports a PDF atomically into a specific workspace (managed under `workspaces/<id>/pdfs`).
///
/// # Errors
///
/// Returns [`CoreError`] if the workspace is unknown, reading/copying/extracting/storing fails.
pub fn ingest_pdf_in_workspace(
    store: &mut Store,
    backend: &dyn PdfBackend,
    source_path: &Path,
    library_dir: &Path,
    workspace_id: i64,
) -> Result<IngestReport, CoreError> {
    ingest_pdf_in_workspace_cancellable(
        store,
        backend,
        source_path,
        library_dir,
        workspace_id,
        None,
    )
}

/// Like [`ingest_pdf_in_workspace`], stopping when `cancel` is set.
///
/// # Errors
///
/// Returns [`CoreError::Cancelled`] if the flag is set, or the usual ingest errors.
pub fn ingest_pdf_in_workspace_cancellable(
    store: &mut Store,
    backend: &dyn PdfBackend,
    source_path: &Path,
    library_dir: &Path,
    workspace_id: i64,
    cancel: Option<&AtomicBool>,
) -> Result<IngestReport, CoreError> {
    let tesseract = TesseractOcr::new();
    let ocr: Option<&dyn OcrBackend> = if TesseractOcr::is_available() {
        Some(&tesseract)
    } else {
        None
    };
    ingest_pdf_with_ocr_in_workspace(
        store,
        backend,
        ocr,
        source_path,
        library_dir,
        workspace_id,
        cancel,
    )
}

fn throw_if_cancelled(cancel: Option<&AtomicBool>) -> Result<(), CoreError> {
    if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        Err(CoreError::Cancelled)
    } else {
        Ok(())
    }
}

/// Imports a PDF atomically using an explicit optional [`OcrBackend`] for poor-text pages
/// (default workspace).
///
/// # Errors
///
/// Returns [`CoreError`] if reading, copying, extracting, or storing fails.
pub fn ingest_pdf_with_ocr(
    store: &mut Store,
    backend: &dyn PdfBackend,
    ocr: Option<&dyn OcrBackend>,
    source_path: &Path,
    library_dir: &Path,
) -> Result<IngestReport, CoreError> {
    ingest_pdf_with_ocr_in_workspace(store, backend, ocr, source_path, library_dir, 1, None)
}

/// Imports a PDF atomically into a workspace using an explicit optional [`OcrBackend`].
///
/// # Errors
///
/// Returns [`CoreError`] if the workspace is unknown, or if reading, copying, extracting, or storing fails.
pub fn ingest_pdf_with_ocr_in_workspace(
    store: &mut Store,
    backend: &dyn PdfBackend,
    ocr: Option<&dyn OcrBackend>,
    source_path: &Path,
    library_dir: &Path,
    workspace_id: i64,
    cancel: Option<&AtomicBool>,
) -> Result<IngestReport, CoreError> {
    if !source_path.is_file() {
        return Err(CoreError::PdfBackend(format!(
            "fichier introuvable : {}",
            source_path.display()
        )));
    }

    throw_if_cancelled(cancel)?;
    validate_pdf_extension(source_path)?;
    validate_pdf_signature(source_path)?;
    throw_if_cancelled(cancel)?;
    if store.workspace(workspace_id)?.is_none() {
        return Err(CoreError::InvalidData(format!(
            "workspace introuvable : {workspace_id}"
        )));
    }
    throw_if_cancelled(cancel)?;
    let source_hash = hash_file_blake3(source_path)?;
    throw_if_cancelled(cancel)?;

    // Déduplication : le même contenu dans le même workspace ne crée pas de doublon.
    if let Some(existing) = store.document_by_dedup_key(workspace_id, &source_hash)? {
        if !matches!(
            existing.status,
            DocumentStatus::Failed | DocumentStatus::Cancelled
        ) {
            let chunk_count = store
                .document_chunks(existing.id, 1_000_000)?
                .len();
            return Ok(IngestReport {
                document_id: existing.id,
                title: existing.title,
                page_count: existing.page_count,
                chunk_count,
                status: existing.status,
            });
        }
    }

    let pdfs_dir = library_dir
        .join("workspaces")
        .join(workspace_id.to_string())
        .join("pdfs");
    fs::create_dir_all(&pdfs_dir)
        .map_err(|err| CoreError::PdfBackend(format!("impossible de créer {pdfs_dir:?} : {err}")))?;

    let managed_path = pdfs_dir.join(format!("{source_hash}.pdf"));
    let temp_path = pdfs_dir.join(format!("{source_hash}.pdf.tmp"));

    let mut created_managed = false;
    if !managed_path.exists() {
        if let Err(err) = copy_streaming(source_path, &temp_path) {
            let _ = fs::remove_file(&temp_path);
            return Err(CoreError::PdfBackend(format!(
                "échec de copie du PDF : {err}"
            )));
        }
        if let Err(err) = fs::rename(&temp_path, &managed_path) {
            let _ = fs::remove_file(&temp_path);
            return Err(CoreError::PdfBackend(format!(
                "échec de finalisation de la copie gérée : {err}"
            )));
        }
        created_managed = true;
    }

    throw_if_cancelled(cancel)?;
    let result = index_managed_pdf(
        store,
        backend,
        ocr,
        source_path,
        &managed_path,
        workspace_id,
        source_hash,
        cancel,
    );
    if result.is_err() && created_managed {
        let _ = fs::remove_file(&managed_path);
    }
    result
}

fn index_managed_pdf(
    store: &mut Store,
    backend: &dyn PdfBackend,
    ocr: Option<&dyn OcrBackend>,
    source_path: &Path,
    managed_path: &Path,
    workspace_id: i64,
    source_hash: String,
    cancel: Option<&AtomicBool>,
) -> Result<IngestReport, CoreError> {
    throw_if_cancelled(cancel)?;
    let mut pages = backend.extract_pages_with_cancel(managed_path, cancel)?;
    if let Some(ocr_engine) = ocr {
        for page in &mut pages {
            throw_if_cancelled(cancel)?;
            if page.text.trim().chars().count() < DEFAULT_POOR_TEXT_THRESHOLD_CHARS {
                if let Ok(png) = backend.render_page(managed_path, page.page_no, 1600) {
                    if let Ok(ocr_text) = ocr_engine.recognize_png(&png) {
                        if ocr_text.trim().chars().count() > page.text.trim().chars().count() {
                            page.text = ocr_text;
                        }
                    }
                }
            }
        }
    }
    let page_count = u32::try_from(pages.len())
        .map_err(|_| CoreError::PdfBackend("nombre de pages hors limites".to_owned()))?;

    throw_if_cancelled(cancel)?;
    let config = ChunkConfig::new(180, 30)?;
    let mut chunks = Vec::new();
    for page in &pages {
        chunks.extend(chunk_page(page.page_no, &page.text, config));
    }

    let status = if chunks.is_empty() {
        DocumentStatus::Unsearchable
    } else {
        DocumentStatus::Indexed
    };

    let title = derive_title(source_path);
    let size_bytes = fs::metadata(source_path).map_or(0, |meta| meta.len());
    let mut new_doc = NewDocument::file(
        title.clone(),
        path_to_string(source_path),
        path_to_string(managed_path),
        source_hash,
        page_count,
        status,
    );
    new_doc.workspace_id = workspace_id;
    new_doc.document_metadata = format!(
        "{{\"mime_type\":\"application/pdf\",\"size_bytes\":{size_bytes},\"suffix\":\".pdf\"}}"
    );

    let (document_id, chunk_ids) = store.insert_document(
        &new_doc,
        &pages,
        &chunks,
        DEFAULT_POOR_TEXT_THRESHOLD_CHARS,
    )?;

    Ok(IngestReport {
        document_id,
        title,
        page_count,
        chunk_count: chunk_ids.len(),
        status,
    })
}

/// Rejects files whose extension is not `.pdf` (case-insensitive).
fn validate_pdf_extension(path: &Path) -> Result<(), CoreError> {
    let is_pdf = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
    if !is_pdf {
        return Err(CoreError::PdfBackend(
            "seuls les fichiers .pdf sont acceptés".to_owned(),
        ));
    }
    Ok(())
}

/// Rejects files whose first bytes are not the PDF signature (`%PDF-`).
fn validate_pdf_signature(path: &Path) -> Result<(), CoreError> {
    let mut file = fs::File::open(path)
        .map_err(|err| CoreError::PdfBackend(format!("impossible d'ouvrir le PDF : {err}")))?;
    let mut header = [0_u8; 5];
    file.read_exact(&mut header).map_err(|err| {
        CoreError::PdfBackend(format!("fichier trop court pour un PDF : {err}"))
    })?;
    if &header != b"%PDF-" {
        return Err(CoreError::PdfBackend(
            "signature PDF invalide (en-tête %PDF- absent)".to_owned(),
        ));
    }
    Ok(())
}

/// Copies a file in 64 KiB chunks instead of loading it fully in memory.
fn copy_streaming(source: &Path, destination: &Path) -> Result<(), CoreError> {
    use std::io::Write as _;
    let mut reader = fs::File::open(source)
        .map_err(|err| CoreError::PdfBackend(format!("impossible d'ouvrir le PDF : {err}")))?;
    let mut writer = fs::File::create(destination)
        .map_err(|err| CoreError::PdfBackend(format!("impossible de créer la copie gérée : {err}")))?;
    let mut buffer = [0_u8; 65_536];
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|err| CoreError::PdfBackend(format!("erreur de lecture PDF : {err}")))?;
        if read == 0 {
            break;
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|err| CoreError::PdfBackend(format!("erreur d'écriture de la copie : {err}")))?;
    }
    Ok(())
}

fn hash_file_blake3(path: &Path) -> Result<String, CoreError> {
    let mut file = fs::File::open(path)
        .map_err(|err| CoreError::PdfBackend(format!("impossible d'ouvrir le PDF : {err}")))?;
    let mut hasher = blake3::Hasher::new();
    let mut buffer = [0_u8; 65_536];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|err| CoreError::PdfBackend(format!("erreur de lecture PDF : {err}")))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn derive_title(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Document sans titre")
        .to_owned()
}

fn path_to_string(path: &Path) -> String {
    PathBuf::from(path).to_string_lossy().into_owned()
}
