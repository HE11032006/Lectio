//! Fast second-stage reranking for large-corpus retrieval (300+ page PDFs).

use crate::SearchHit;

/// Reranks candidate hits by combining their initial RRF/BM25 score with exact phrase
/// and query-term coverage bonuses, returning at most `top_k` results.
#[must_use]
pub fn rerank_hits(query: &str, mut hits: Vec<SearchHit>, top_k: usize) -> Vec<SearchHit> {
    if hits.is_empty() || top_k == 0 {
        return Vec::new();
    }

    let normalized_query = normalize_text(query);
    let terms: Vec<&str> = normalized_query
        .split_whitespace()
        .filter(|t| t.chars().count() >= 3)
        .collect();

    if !terms.is_empty() {
        for hit in &mut hits {
            let norm_text = normalize_text(&hit.text);
            let matched = terms.iter().filter(|t| norm_text.contains(*t)).count();
            let coverage = matched as f64 / terms.len() as f64;
            let exact_phrase_bonus = if terms.len() >= 2 && norm_text.contains(&normalized_query) {
                0.25
            } else {
                0.0
            };

            hit.score += (coverage * 0.15) + exact_phrase_bonus;
        }
    }

    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    hits.truncate(top_k);
    hits
}

fn normalize_text(input: &str) -> String {
    input
        .chars()
        .map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChunkId, DocumentId, PageNumber};

    #[test]
    fn boosts_exact_phrase_and_term_coverage() {
        let p1 = PageNumber::new(1).expect("valid page");
        let hits = vec![
            SearchHit {
                chunk_id: ChunkId::new(1),
                document_id: DocumentId::new(1),
                page_no: p1,
                text: "Le protocole utilise des tables.".to_owned(),
                score: 0.03,
            },
            SearchHit {
                chunk_id: ChunkId::new(2),
                document_id: DocumentId::new(1),
                page_no: p1,
                text: "Le routage statique configure les routes manuellement.".to_owned(),
                score: 0.02,
            },
        ];

        let reranked = rerank_hits("routage statique", hits, 2);
        assert_eq!(reranked[0].chunk_id, ChunkId::new(2));
    }
}
