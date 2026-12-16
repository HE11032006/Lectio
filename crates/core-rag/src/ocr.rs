//! Optical Character Recognition (OCR) fallback for scanned or poor-text PDF pages.

use std::{fs, process::Command};

use crate::CoreError;

/// Extracts text from PNG image bytes.
pub trait OcrBackend: Send + Sync {
    /// Runs OCR on PNG-encoded page bytes and returns extracted text.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::PdfBackend`] if the OCR engine cannot run.
    fn recognize_png(&self, png_bytes: &[u8]) -> Result<String, CoreError>;
}

/// OCR backend powered by the local `tesseract` CLI (`fra+eng`).
#[derive(Debug, Clone)]
pub struct TesseractOcr {
    languages: String,
}

impl TesseractOcr {
    /// Creates a Tesseract OCR backend with default `fra+eng` languages.
    #[must_use]
    pub fn new() -> Self {
        Self {
            languages: "fra+eng".to_owned(),
        }
    }

    /// Returns `true` if `tesseract` is available in `PATH`.
    #[must_use]
    pub fn is_available() -> bool {
        Command::new("tesseract")
            .arg("--version")
            .output()
            .is_ok_and(|out| out.status.success())
    }
}

impl Default for TesseractOcr {
    fn default() -> Self {
        Self::new()
    }
}

impl OcrBackend for TesseractOcr {
    fn recognize_png(&self, png_bytes: &[u8]) -> Result<String, CoreError> {
        let temp_dir = std::env::temp_dir();
        let temp_png = temp_dir.join(format!("lectio_ocr_{}.png", std::process::id()));
        fs::write(&temp_png, png_bytes)
            .map_err(|err| CoreError::PdfBackend(format!("échec écriture image OCR : {err}")))?;

        let output = Command::new("tesseract")
            .arg(&temp_png)
            .arg("stdout")
            .arg("-l")
            .arg(&self.languages)
            .arg("--psm")
            .arg("6")
            .output();

        let _ = fs::remove_file(&temp_png);

        let output = output.map_err(|err| {
            CoreError::PdfBackend(format!("tesseract indisponible sur cette machine : {err}"))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(CoreError::PdfBackend(format!("erreur tesseract : {stderr}")));
        }

        Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    }
}
