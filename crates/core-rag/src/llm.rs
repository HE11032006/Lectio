//! Local LLM and embedding client (Ollama-compatible HTTP on localhost).

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{CoreError, SearchHit};

/// Configuration for the local inference server (Ollama by default).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalLlmConfig {
    /// Base URL of the local inference server.
    pub base_url: String,
    /// Model name used for grounded answer synthesis.
    pub chat_model: String,
    /// Model name used for dense text embeddings.
    pub embed_model: String,
}

impl Default for LocalLlmConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:11434".to_owned(),
            chat_model: "qwen2.5:3b".to_owned(),
            embed_model: "nomic-embed-text".to_owned(),
        }
    }
}

/// Client for local embedding generation and grounded response synthesis.
pub struct LocalLlmClient {
    config: LocalLlmConfig,
    agent: ureq::Agent,
}

#[derive(Serialize)]
struct EmbedRequest<'a> {
    model: &'a str,
    input: &'a [&'a str],
}

#[derive(Deserialize)]
struct EmbedResponse {
    embeddings: Vec<Vec<f32>>,
}

#[derive(Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: Vec<ChatMessage<'a>>,
    stream: bool,
}

#[derive(Deserialize)]
struct ChatResponse {
    message: ChatMessageResponse,
}

#[derive(Deserialize)]
struct ChatMessageResponse {
    content: String,
}

impl LocalLlmClient {
    /// Creates a new client with the given local server configuration.
    #[must_use]
    pub fn new(config: LocalLlmConfig) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(2))
            .timeout_read(Duration::from_secs(60))
            .build();
        Self { config, agent }
    }

    /// Generates dense vector embeddings for a batch of texts via `/api/embed`.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn embed_texts(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, CoreError> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("{}/api/embed", self.config.base_url.trim_end_matches('/'));
        let resp: EmbedResponse = self
            .agent
            .post(&url)
            .send_json(EmbedRequest {
                model: &self.config.embed_model,
                input: texts,
            })
            .map_err(|err| CoreError::Llm(format!("embedding local indisponible : {err}")))?
            .into_json()
            .map_err(|err| CoreError::Llm(format!("réponse embedding invalide : {err}")))?;

        Ok(resp.embeddings)
    }

    /// Synthesizes a source-grounded answer in French from retrieved passages via `/api/chat`.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn synthesize_answer(&self, question: &str, hits: &[SearchHit]) -> Result<String, CoreError> {
        if hits.is_empty() {
            return Ok(
                "Aucun passage pertinent n'a été trouvé dans ce document pour répondre à cette question."
                    .to_owned(),
            );
        }

        let mut context = String::new();
        for hit in hits {
            context.push_str(&format!("[Page {}]\n{}\n\n", hit.page_no.get(), hit.text));
        }

        let system_prompt = "Tu es Lectio, un assistant local de révision strictement fondé sur les sources fournies. \
Réponds en français de manière claire et précise, uniquement à partir des extraits ci-dessous. \
Cite toujours les pages utilisées au format [Page X]. \
Si les extraits ne permettent pas de répondre avec certitude, dis-le clairement sans rien inventer.";

        let user_prompt = format!("Extraits du document :\n\n{context}Question : {question}");
        let url = format!("{}/api/chat", self.config.base_url.trim_end_matches('/'));

        let resp: ChatResponse = self
            .agent
            .post(&url)
            .send_json(ChatRequest {
                model: &self.config.chat_model,
                messages: vec![
                    ChatMessage {
                        role: "system",
                        content: system_prompt,
                    },
                    ChatMessage {
                        role: "user",
                        content: &user_prompt,
                    },
                ],
                stream: false,
            })
            .map_err(|err| CoreError::Llm(format!("modèle local indisponible : {err}")))?
            .into_json()
            .map_err(|err| CoreError::Llm(format!("réponse du modèle invalide : {err}")))?;

        Ok(resp.message.content.trim().to_owned())
    }
}
