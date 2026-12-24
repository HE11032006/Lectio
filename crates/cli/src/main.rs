//! Development CLI for the local PDF revision assistant.

use std::{env, path::PathBuf};

use anyhow::{bail, Result};
use core_rag::{
    ingest_pdf, LocalLlmClient, LocalLlmConfig, PdfiumBackend, Store, TesseractOcr,
};

fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let Some(cmd) = args.next() else {
        println!(
            "Usage: textocr-cli <db_path> <list|import|search|settings|reset-onboarding|models|capabilities> [arg]"
        );
        return Ok(());
    };

    let db_path = PathBuf::from(cmd);
    let action = args.next().unwrap_or_else(|| "list".to_owned());
    let mut store = Store::open(&db_path)?;

    match action.as_str() {
        "list" => {
            for doc in store.documents()? {
                println!("[{}] {} ({} pages)", doc.id.get(), doc.title, doc.page_count);
            }
        }
        "import" => {
            let Some(pdf_path) = args.next() else {
                bail!("missing PDF path");
            };
            let lib_dir = db_path
                .parent()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            let backend = PdfiumBackend::new();
            let report = ingest_pdf(&mut store, &backend, &PathBuf::from(pdf_path), &lib_dir)?;
            println!(
                "Imported [{}] {} ({} pages, {} chunks)",
                report.document_id.get(),
                report.title,
                report.page_count,
                report.chunk_count
            );
        }
        "search" => {
            let Some(query) = args.next() else {
                bail!("missing search query");
            };
            for hit in store.search_bm25(&[], &query, 5)? {
                println!("[Doc {} · Page {}] {}", hit.document_id.get(), hit.page_no.get(), hit.text);
            }
        }
        "settings" => {
            let settings = store.get_settings()?;
            if settings.is_empty() {
                println!("(aucun réglage enregistré)");
            } else {
                let mut pairs: Vec<_> = settings.into_iter().collect();
                pairs.sort_by(|a, b| a.0.cmp(&b.0));
                for (key, value) in pairs {
                    println!("{key} = {value}");
                }
            }
        }
        "reset-onboarding" => {
            store.delete_setting("onboarding_completed")?;
            println!("onboarding_completed supprimé : la 1re configuration s'affichera au prochain lancement.");
        }
        "models" => {
            let settings = store.get_settings()?;
            let mut config = LocalLlmConfig::default();
            if let Some(url) = settings.get("ollama_base_url").map(|s| s.trim()).filter(|s| !s.is_empty()) {
                config.base_url = url.to_owned();
            }
            println!("Ollama URL: {}", config.base_url);
            let models = LocalLlmClient::new(config).list_local_models()?;
            if models.is_empty() {
                println!("(aucun modèle détecté)");
            } else {
                for model in models {
                    let size_mb = model.size / (1024 * 1024);
                    let caps = if model.capabilities.is_empty() {
                        "inconnues".to_owned()
                    } else {
                        model.capabilities.join(", ")
                    };
                    println!("- {} ({size_mb} Mo) [capacités: {caps}]", model.name);
                }
            }
        }
        "capabilities" => {
            let ocr_ok = TesseractOcr::is_available();
            let whisper_ok = std::process::Command::new("whisper")
                .arg("--help")
                .output()
                .is_ok_and(|o| o.status.success());
            let ffmpeg_ok = std::process::Command::new("ffmpeg")
                .arg("-version")
                .output()
                .is_ok_and(|o| o.status.success());
            println!("OCR (tesseract): {}", if ocr_ok { "disponible" } else { "absent" });
            println!("Whisper: {}", if whisper_ok { "disponible" } else { "absent" });
            println!("FFmpeg: {}", if ffmpeg_ok { "disponible" } else { "absent" });
        }
        other => bail!("unknown command: {other}"),
    }

    Ok(())
}
