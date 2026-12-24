//! Pdfium-backed implementation of [`PdfBackend`].

use std::{
    io::Cursor,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

use image::{ImageFormat, RgbaImage};
use pdfium_render::prelude::*;

use crate::{CoreError, ExtractedPage, PageNumber, PdfBackend};

/// PDF backend powered by Pdfium (`pdfium.dll` / `libpdfium`).
pub struct PdfiumBackend {
    library_path: Option<PathBuf>,
}

impl PdfiumBackend {
    /// Creates a backend that searches for `pdfium` in the executable directory or system paths.
    #[must_use]
    pub const fn new() -> Self {
        Self { library_path: None }
    }

    /// Creates a backend that loads `pdfium` from a specific directory or library path.
    #[must_use]
    pub fn with_library_path(path: impl Into<PathBuf>) -> Self {
        Self {
            library_path: Some(path.into()),
        }
    }

    fn bind(&self) -> Result<Pdfium, CoreError> {
        let bindings = match &self.library_path {
            Some(path) => Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path(path))
                .or_else(|_| Pdfium::bind_to_library(path)),
            None => Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path("./"))
                .or_else(|_| Pdfium::bind_to_system_library()),
        }
        .map_err(|err| {
            CoreError::PdfBackend(format!(
                "impossible de charger pdfium (placez pdfium.dll à côté de l'exécutable) : {err}"
            ))
        })?;

        Ok(Pdfium::new(bindings))
    }
}

impl Default for PdfiumBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl PdfBackend for PdfiumBackend {
    fn extract_pages(&self, path: &Path) -> Result<Vec<ExtractedPage>, CoreError> {
        self.extract_pages_with_cancel(path, None)
    }

    fn extract_pages_with_cancel(
        &self,
        path: &Path,
        cancel: Option<&AtomicBool>,
    ) -> Result<Vec<ExtractedPage>, CoreError> {
        let pdfium = self.bind()?;
        let document = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|err| CoreError::PdfBackend(format!("échec d'ouverture du PDF : {err}")))?;

        let mut pages = Vec::with_capacity(usize::from(document.pages().len()));
        for (index, page) in document.pages().iter().enumerate() {
            if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                return Err(CoreError::Cancelled);
            }
            let page_num_u32 = u32::try_from(index + 1)
                .map_err(|_| CoreError::PdfBackend("nombre de pages hors limites".to_owned()))?;
            let page_no = PageNumber::new(page_num_u32)?;
            let text = page
                .text()
                .map_err(|err| {
                    CoreError::PdfBackend(format!(
                        "échec d'extraction texte page {} : {err}",
                        page_no.get()
                    ))
                })?
                .all();
            pages.push(ExtractedPage { page_no, text });
        }

        Ok(pages)
    }

    fn render_page(
        &self,
        path: &Path,
        page_no: PageNumber,
        width: u32,
    ) -> Result<Vec<u8>, CoreError> {
        let pdfium = self.bind()?;
        let document = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|err| CoreError::PdfBackend(format!("échec d'ouverture du PDF : {err}")))?;

        let index = u16::try_from(page_no.get() - 1)
            .map_err(|_| CoreError::PdfBackend("numéro de page hors limites".to_owned()))?;
        let page = document
            .pages()
            .get(index)
            .map_err(|err| CoreError::PdfBackend(format!("page introuvable : {err}")))?;

        let target_width = i32::try_from(width.max(64))
            .map_err(|_| CoreError::PdfBackend("largeur de rendu invalide".to_owned()))?;
        let config = PdfRenderConfig::new().set_target_width(target_width);
        let bitmap = page
            .render_with_config(&config)
            .map_err(|err| CoreError::PdfBackend(format!("échec de rendu de la page : {err}")))?;

        let img_width = u32::try_from(bitmap.width())
            .map_err(|_| CoreError::PdfBackend("largeur bitmap invalide".to_owned()))?;
        let img_height = u32::try_from(bitmap.height())
            .map_err(|_| CoreError::PdfBackend("hauteur bitmap invalide".to_owned()))?;

        let rgba = bitmap.as_rgba_bytes();
        let img = RgbaImage::from_raw(img_width, img_height, rgba)
            .ok_or_else(|| CoreError::PdfBackend("tampon RGBA invalide".to_owned()))?;

        let mut png_bytes = Cursor::new(Vec::new());
        img.write_to(&mut png_bytes, ImageFormat::Png)
            .map_err(|err| CoreError::PdfBackend(format!("échec d'encodage PNG : {err}")))?;

        Ok(png_bytes.into_inner())
    }
}
