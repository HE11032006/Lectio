//! PDF extraction and rendering abstractions.

use std::{num::NonZeroU32, path::Path, sync::atomic::AtomicBool};

use crate::CoreError;

/// A one-indexed PDF page number.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PageNumber(NonZeroU32);

impl PageNumber {
    /// Creates a page number from a one-indexed value.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::InvalidPageNumber`] when `value` is zero.
    pub fn new(value: u32) -> Result<Self, CoreError> {
        NonZeroU32::new(value)
            .map(Self)
            .ok_or(CoreError::InvalidPageNumber)
    }

    /// Returns the one-indexed page number.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0.get()
    }
}

/// Text extracted from one PDF page before chunking.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedPage {
    /// One-indexed page number in the source PDF.
    pub page_no: PageNumber,
    /// Raw text provided by the backend.
    pub text: String,
}

/// Extracts text and renders pages without coupling the core to one PDF engine.
pub trait PdfBackend: Send + Sync {
    /// Extracts text page by page from a PDF.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::PdfBackend`] when the PDF cannot be read or extracted.
    fn extract_pages(&self, path: &Path) -> Result<Vec<ExtractedPage>, CoreError>;

    /// Like [`PdfBackend::extract_pages`], stopping between pages if `cancel` is set.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Cancelled`] when the flag is set, or [`CoreError::PdfBackend`].
    fn extract_pages_with_cancel(
        &self,
        path: &Path,
        cancel: Option<&AtomicBool>,
    ) -> Result<Vec<ExtractedPage>, CoreError> {
        let _ = cancel;
        self.extract_pages(path)
    }

    /// Renders one PDF page to PNG bytes at the requested pixel width.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::PdfBackend`] when the page cannot be rendered.
    fn render_page(&self, path: &Path, page_no: PageNumber, width: u32) -> Result<Vec<u8>, CoreError>;
}
