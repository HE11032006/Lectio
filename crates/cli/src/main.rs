//! Development CLI for the local PDF revision assistant.

use std::{env, path::PathBuf};

use anyhow::{bail, Result};
use core_rag::{ingest_pdf, PdfiumBackend, Store};

fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let Some(cmd) = args.next() else {
        println!("Usage: textocr-cli <db_path> <list|import|search> [arg]");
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
        other => bail!("unknown command: {other}"),
    }

    Ok(())
}
