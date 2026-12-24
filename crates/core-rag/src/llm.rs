//! Local LLM and embedding client (Ollama-compatible HTTP on localhost).

use std::{
    io::{BufRead, BufReader},
    time::Duration,
};

use serde::{Deserialize, Serialize};

use crate::{CoreError, PageNumber, SearchHit};

/// Type of local Studio artifact to generate from document sources.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StudioKind {
    /// Multiple-choice revision quiz with answers and page references.
    Quiz,
    /// Structured revision sheet / summary report.
    Report,
    /// Hierarchical mind map outline in Markdown.
    MindMap,
    /// Two-voice revision dialogue meant to be read aloud.
    Podcast,
    /// Structured Markdown summary.
    Summary,
    /// Flashcard deck (same payload shape as `Report`).
    Flashcards,
    /// Word document source (Markdown converted to `.docx` by the shell).
    Docx,
    /// Slide deck source (Markdown converted to `.pptx` by the shell).
    Pptx,
    /// Spreadsheet source (lines converted to `.xlsx` by the shell).
    Xlsx,
    /// Standalone HTML page.
    Html,
    /// PDF source (plain text converted to a simple PDF by the shell).
    Pdf,
}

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
            embed_model: crate::BUNDLED_EMBEDDER_ID.to_owned(),
        }
    }
}

/// Versioned description of the embedding model that built an index.
/// Stored as JSON in `embedding_indexes.spec` so later config edits cannot
/// silently change the meaning of existing vectors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedderSpec {
    /// Model identifier (Ollama tag for the current provider).
    pub id: String,
    /// Execution provider (`ollama` today; ONNX would be a new provider value).
    pub provider: String,
    /// Vector dimensions when known (Ollama reports them with the vectors).
    pub dimensions: Option<u32>,
    /// Optional asymmetric prefixes for questions vs passages.
    pub query_prefix: String,
    /// Prefix prepended to document passages.
    pub document_prefix: String,
    /// Texts embedded per request.
    pub batch: usize,
    /// Whether vectors are L2-normalized before storage.
    pub normalize: bool,
}

impl EmbedderSpec {
    /// Spec matching a plain Ollama embedding model.
    #[must_use]
    pub fn ollama(model: impl Into<String>) -> Self {
        Self {
            id: model.into(),
            provider: "ollama".to_owned(),
            dimensions: None,
            query_prefix: String::new(),
            document_prefix: String::new(),
            batch: 32,
            normalize: true,
        }
    }
}

/// Metadata for a local model installed on the inference server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelInfo {
    /// Model tag name (e.g. `qwen2.5:3b`).
    pub name: String,
    /// Size on disk in bytes.
    pub size: u64,
    /// Capabilities reported by Ollama (`completion`, `vision`, `tools`, `thinking`, `embedding`).
    #[serde(default)]
    pub capabilities: Vec<String>,
}

#[derive(Deserialize)]
struct TagsResponse {
    models: Vec<TagModel>,
}

#[derive(Deserialize)]
struct TagModel {
    name: String,
    #[serde(default)]
    size: u64,
}

#[derive(Serialize)]
struct PullRequest<'a> {
    model: &'a str,
    stream: bool,
}

#[derive(Deserialize)]
struct PullProgressLine {
    #[serde(default)]
    status: String,
    #[serde(default)]
    total: u64,
    #[serde(default)]
    completed: u64,
    error: Option<String>,
}

#[derive(Serialize)]
struct ShowRequest<'a> {
    model: &'a str,
}

#[derive(Deserialize)]
struct ShowResponse {
    #[serde(default)]
    capabilities: Vec<String>,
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

const CHAT_KEEP_ALIVE: &str = "30m";

#[derive(Serialize)]
struct OllamaOptions {
    num_ctx: u32,
}

#[derive(Serialize)]
struct GenerateRequest<'a> {
    model: &'a str,
    prompt: &'a str,
    stream: bool,
    keep_alive: &'a str,
}

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: Vec<ChatMessage<'a>>,
    stream: bool,
    keep_alive: &'a str,
    options: OllamaOptions,
}

#[derive(Deserialize)]
struct ChatResponse {
    message: ChatMessageResponse,
}

#[derive(Deserialize)]
struct ChatMessageResponse {
    #[serde(default)]
    content: String,
    #[serde(default)]
    thinking: String,
    #[serde(default)]
    tool_calls: Option<Vec<ToolCall>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ToolCall {
    function: ToolFunctionCall,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ToolFunctionCall {
    name: String,
    #[serde(default)]
    arguments: serde_json::Value,
}

#[derive(Serialize)]
struct AgentChatMessage {
    role: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_calls: Option<Vec<ToolCall>>,
}

#[derive(Serialize)]
struct AgentChatRequest<'a> {
    model: &'a str,
    messages: &'a [AgentChatMessage],
    stream: bool,
    keep_alive: &'a str,
    options: OllamaOptions,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tools: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct ChatStreamChunk {
    message: Option<ChatMessageResponse>,
    done: bool,
}

impl LocalLlmClient {
    /// Creates a new client with the given local server configuration.
    #[must_use]
    pub fn new(config: LocalLlmConfig) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(5))
            .timeout_read(Duration::from_secs(600))
            .build();
        Self { config, agent }
    }

    /// Loads the chat model into Ollama memory without generating a reply.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if Ollama is unreachable or refuses the model.
    pub fn preload_chat_model(&self) -> Result<(), CoreError> {
        if self.config.chat_model.trim().is_empty() {
            return Ok(());
        }
        let url = format!(
            "{}/api/generate",
            self.config.base_url.trim_end_matches('/')
        );
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(2))
            .timeout_read(Duration::from_secs(180))
            .build();
        agent
            .post(&url)
            .send_json(GenerateRequest {
                model: &self.config.chat_model,
                prompt: "",
                stream: false,
                keep_alive: CHAT_KEEP_ALIVE,
            })
            .map_err(|err| CoreError::Llm(format!("préchargement impossible : {err}")))?;
        Ok(())
    }

    /// Lists models already installed on the local Ollama server (`GET /api/tags`).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns invalid JSON.
    pub fn list_local_models(&self) -> Result<Vec<LocalModelInfo>, CoreError> {
        let url = format!("{}/api/tags", self.config.base_url.trim_end_matches('/'));
        let resp: TagsResponse = self
            .agent
            .get(&url)
            .call()
            .map_err(|err| CoreError::Llm(format!("serveur Ollama injoignable : {err}")))?
            .into_json()
            .map_err(|err| CoreError::Llm(format!("liste de modèles invalide : {err}")))?;

        Ok(resp
            .models
            .into_iter()
            .map(|m| LocalModelInfo {
                capabilities: self.model_capabilities(&m.name),
                name: m.name,
                size: m.size,
            })
            .collect())
    }

    /// Reads the capabilities Ollama declares for an installed model (`POST /api/show`).
    /// Older Ollama versions may not report capabilities; an empty list is then returned.
    fn model_capabilities(&self, model: &str) -> Vec<String> {
        let url = format!("{}/api/show", self.config.base_url.trim_end_matches('/'));
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(2))
            .timeout_read(Duration::from_secs(5))
            .build();
        agent
            .post(&url)
            .send_json(ShowRequest { model })
            .ok()
            .and_then(|response| response.into_json::<ShowResponse>().ok())
            .map(|show| show.capabilities)
            .unwrap_or_default()
    }

    /// Downloads a model onto the local Ollama server (`POST /api/pull`).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the download fails or the server is unreachable.
    pub fn pull_local_model(&self, model: &str) -> Result<(), CoreError> {
        self.pull_local_model_progress(model, |_, _, _| {})
    }

    /// Like [`Self::pull_local_model`], calling `on_progress(completed, total, status)` on each stream line.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the download fails or the server is unreachable.
    pub fn pull_local_model_progress<F>(
        &self,
        model: &str,
        mut on_progress: F,
    ) -> Result<(), CoreError>
    where
        F: FnMut(u64, u64, &str),
    {
        let url = format!("{}/api/pull", self.config.base_url.trim_end_matches('/'));
        let pull_agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(3))
            .timeout_read(Duration::from_secs(600))
            .build();
        let response = pull_agent
            .post(&url)
            .send_json(PullRequest {
                model,
                stream: true,
            })
            .map_err(|err| CoreError::Llm(format!("échec du téléchargement de {model} : {err}")))?;
        let reader = BufReader::new(response.into_reader());
        for line in reader.lines() {
            let line = line.map_err(|err| CoreError::Llm(format!("flux pull interrompu : {err}")))?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: PullProgressLine = serde_json::from_str(trimmed).unwrap_or(PullProgressLine {
                status: trimmed.to_owned(),
                total: 0,
                completed: 0,
                error: None,
            });
            if let Some(error) = parsed.error.filter(|value| !value.is_empty()) {
                return Err(CoreError::Llm(format!("échec du téléchargement de {model} : {error}")));
            }
            on_progress(parsed.completed, parsed.total, &parsed.status);
        }
        Ok(())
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

        Ok(resp
            .embeddings
            .into_iter()
            .map(|vector| {
                let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
                if norm > 0.0 {
                    vector.iter().map(|value| value / norm).collect()
                } else {
                    vector
                }
            })
            .collect())
    }

    /// Embeds a single question (query prefix applied for asymmetric models).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable.
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>, CoreError> {
        let spec = EmbedderSpec::ollama(self.config.embed_model.clone());
        let prefixed = format!("{}{text}", spec.query_prefix);
        let mut vectors = self.embed_texts(&[prefixed.as_str()])?;
        Ok(vectors.pop().unwrap_or_default())
    }

    /// Embeds document passages in spec-sized batches (document prefix applied).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable.
    pub fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, CoreError> {
        let spec = EmbedderSpec::ollama(self.config.embed_model.clone());
        let prefixed: Vec<String> = texts
            .iter()
            .map(|text| format!("{}{text}", spec.document_prefix))
            .collect();
        let mut out = Vec::with_capacity(prefixed.len());
        for batch in prefixed.chunks(spec.batch.max(1)) {
            let refs: Vec<&str> = batch.iter().map(String::as_str).collect();
            out.extend(self.embed_texts(&refs)?);
        }
        Ok(out)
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
        for (idx, hit) in hits.iter().enumerate() {
            context.push_str(&format!(
                "[{}] [Page {}]\n{}\n\n",
                idx + 1,
                hit.page_no.get(),
                hit.text
            ));
        }

        let system_prompt = "Tu es Lectio, un assistant local de révision strictement fondé sur les sources fournies. \
Réponds en français de manière claire et précise, uniquement à partir des extraits ci-dessous. \
Cite les passages uniquement sous la forme [1], [2], … correspondant à la numérotation des extraits. \
Si les extraits ne permettent pas de répondre avec certitude, dis-le clairement sans rien inventer.";

        let user_prompt = format!("Extraits du document :\n\n{context}Question : {question}");
        self.send_chat(system_prompt, &user_prompt)
    }

    /// Streams a source-grounded answer token by token via `/api/chat` (`stream: true`).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn synthesize_answer_stream<F, Th>(
        &self,
        question: &str,
        hits: &[SearchHit],
        history: &[(String, String)],
        mut on_token: F,
        mut on_thought: Th,
    ) -> Result<String, CoreError>
    where
        F: FnMut(&str) -> bool,
        Th: FnMut(&str) -> bool,
    {
        let (system_prompt, user_prompt) = if hits.is_empty() {
            (
                "Tu es Lectio, un assistant local de révision chaleureux et précis. \
Réponds en français. Si l'utilisateur te salue ou pose une question générale, réponds naturellement et propose-lui de l'aider sur ses documents. \
Si la question porte sur un fait précis absent des extraits, dis-le clairement sans rien inventer.",
                question.to_owned(),
            )
        } else {
            let mut context = String::new();
            for (idx, hit) in hits.iter().enumerate() {
                let snippet: String = hit.text.chars().take(1400).collect();
                context.push_str(&format!(
                    "[{}] [Page {}]\n{}\n\n",
                    idx + 1,
                    hit.page_no.get(),
                    snippet
                ));
            }
            (
                "Tu es Lectio, un assistant local de révision fondé sur les sources fournies. \
Réponds en français de manière claire et précise. Si l'utilisateur te salue ou demande un aperçu général, réponds naturellement en t'appuyant sur les extraits disponibles. \
Cite les passages utilisés sous la forme [1], [2], … correspondant à la numérotation des extraits. \
Si une information demandée n'est pas dans les extraits, dis-le clairement sans rien inventer.",
                format!("Extraits du document :\n\n{context}Question : {question}"),
            )
        };
        let url = format!("{}/api/chat", self.config.base_url.trim_end_matches('/'));

        let mut messages = vec![ChatMessage {
            role: "system",
            content: system_prompt,
        }];
        for (role, content) in history {
            messages.push(ChatMessage {
                role,
                content,
            });
        }
        messages.push(ChatMessage {
            role: "user",
            content: &user_prompt,
        });

        let resp = self
            .agent
            .post(&url)
            .send_json(ChatRequest {
                model: &self.config.chat_model,
                messages,
                stream: true,
                keep_alive: CHAT_KEEP_ALIVE,
                options: OllamaOptions { num_ctx: 4096 },
            })
            .map_err(|err| CoreError::Llm(format!("modèle local indisponible : {err}")))?;

        let reader = BufReader::new(resp.into_reader());
        let mut full = String::new();
        for line in reader.lines() {
            let line = line.map_err(|err| CoreError::Llm(format!("flux interrompu : {err}")))?;
            if line.trim().is_empty() {
                continue;
            }
            let chunk: ChatStreamChunk = serde_json::from_str(&line)
                .map_err(|err| CoreError::Llm(format!("chunk JSON invalide : {err}")))?;
            if let Some(msg) = chunk.message {
                if !msg.thinking.is_empty() && !on_thought(&msg.thinking) {
                    break;
                }
                if !msg.content.is_empty() {
                    full.push_str(&msg.content);
                    if !on_token(&msg.content) {
                        break;
                    }
                }
            }
            if chunk.done {
                break;
            }
        }

        Ok(full.trim().to_owned())
    }

    /// Runs an agentic tool-calling loop with Ollama (`/api/chat`) so the model
    /// decides when to search sources (`search_sources`) or read the document
    /// (`read_document`) instead of forcing retrieval on greetings.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn synthesize_with_tools_stream<F, Th, T>(
        &self,
        question: &str,
        history: &[(String, String)],
        mut on_token: F,
        mut on_thought: Th,
        mut on_tool: T,
    ) -> Result<String, CoreError>
    where
        F: FnMut(&str) -> bool,
        Th: FnMut(&str) -> bool,
        T: FnMut(&str, &serde_json::Value) -> Result<String, CoreError>,
    {
        let system_prompt = "Tu es Lectio, un assistant local de révision qui travaille sur les documents de l'utilisateur.\n\
Tu disposes de deux outils :\n\
- `search_sources(query)` : cherche des passages pertinents dans les documents sélectionnés (par mots-clés).\n\
- `read_document(limit)` : lit les premiers passages du document (utile pour un résumé, une vue d'ensemble, ou si `search_sources` ne trouve rien).\n\n\
Règles :\n\
1. Si l'utilisateur te salue ou pose une question conversationnelle générale (ex. « salut », « ça va ? », « merci »), réponds directement et naturellement en français sans appeler d'outil.\n\
2. Pour toute question sur le contenu des documents, appelle `search_sources` (ou `read_document` pour un aperçu général).\n\
3. Cite les passages utilisés sous la forme [1], [2], … correspondant aux numéros renvoyés par les outils.\n\
4. Si l'information n'est pas dans les passages obtenus, dis-le clairement sans rien inventer.";

        let tools = vec![
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": "search_sources",
                    "description": "Recherche des passages pertinents dans les documents PDF sélectionnés.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "query": {
                                "type": "string",
                                "description": "Mots-clés ou question à rechercher dans les sources."
                            }
                        },
                        "required": ["query"]
                    }
                }
            }),
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": "read_document",
                    "description": "Lit les premiers passages du document sélectionné pour obtenir une vue d'ensemble ou un résumé.",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "limit": {
                                "type": "integer",
                                "description": "Nombre de passages à lire (entre 1 et 5)."
                            }
                        }
                    }
                }
            }),
        ];

        let mut messages = vec![AgentChatMessage {
            role: "system".to_owned(),
            content: system_prompt.to_owned(),
            tool_calls: None,
        }];
        for (role, content) in history {
            messages.push(AgentChatMessage {
                role: role.clone(),
                content: content.clone(),
                tool_calls: None,
            });
        }
        messages.push(AgentChatMessage {
            role: "user".to_owned(),
            content: question.to_owned(),
            tool_calls: None,
        });

        let url = format!("{}/api/chat", self.config.base_url.trim_end_matches('/'));
        let mut final_text = String::new();

        for _step in 0..4 {
            let resp = self
                .agent
                .post(&url)
                .send_json(AgentChatRequest {
                    model: &self.config.chat_model,
                    messages: &messages,
                    stream: true,
                    keep_alive: CHAT_KEEP_ALIVE,
                    options: OllamaOptions { num_ctx: 4096 },
                    tools: tools.clone(),
                })
                .map_err(|err| CoreError::Llm(format!("modèle local indisponible : {err}")))?;

            let reader = BufReader::new(resp.into_reader());
            let mut step_text = String::new();
            let mut step_calls: Vec<ToolCall> = Vec::new();
            let mut stopped = false;

            for line in reader.lines() {
                let line = line.map_err(|err| CoreError::Llm(format!("flux interrompu : {err}")))?;
                if line.trim().is_empty() {
                    continue;
                }
                let chunk: ChatStreamChunk = serde_json::from_str(&line)
                    .map_err(|err| CoreError::Llm(format!("chunk JSON invalide : {err}")))?;
                if let Some(msg) = chunk.message {
                    if let Some(calls) = msg.tool_calls {
                        step_calls.extend(calls);
                    }
                    if !msg.thinking.is_empty() && !on_thought(&msg.thinking) {
                        stopped = true;
                        break;
                    }
                    if !msg.content.is_empty() {
                        step_text.push_str(&msg.content);
                        if !on_token(&msg.content) {
                            stopped = true;
                            break;
                        }
                    }
                }
                if chunk.done {
                    break;
                }
            }

            if !step_text.is_empty() {
                final_text.push_str(&step_text);
            }
            if stopped || step_calls.is_empty() {
                break;
            }

            messages.push(AgentChatMessage {
                role: "assistant".to_owned(),
                content: step_text,
                tool_calls: Some(step_calls.clone()),
            });

            for call in step_calls {
                let output = on_tool(&call.function.name, &call.function.arguments)?;
                messages.push(AgentChatMessage {
                    role: "tool".to_owned(),
                    content: output,
                    tool_calls: None,
                });
            }
        }

        Ok(final_text.trim().to_owned())
    }

    /// Generates a Studio artifact (quiz, revision report, or mind map) from document chunks.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn generate_studio(
        &self,
        kind: StudioKind,
        title: &str,
        chunks: &[(PageNumber, String)],
    ) -> Result<String, CoreError> {
        self.generate_studio_with_prompt(kind, title, chunks, None)
    }

    /// Generates a Studio artifact, optionally steered by a user prompt.
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the local server is unreachable or returns an error.
    pub fn generate_studio_with_prompt(
        &self,
        kind: StudioKind,
        title: &str,
        chunks: &[(PageNumber, String)],
        prompt: Option<&str>,
    ) -> Result<String, CoreError> {
        if chunks.is_empty() {
            return Err(CoreError::InvalidData(
                "aucun passage exploitable pour générer dans le Studio".to_owned(),
            ));
        }

        let mut context = String::new();
        for (page_no, text) in chunks.iter().take(16) {
            context.push_str(&format!("[Page {}]\n{}\n\n", page_no.get(), text));
        }

        let instruction = match kind {
            StudioKind::Quiz => {
                "Génère un QCM de révision de 4 questions en français basé uniquement sur ces extraits. \
                 Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant/après, sans balises markdown) au format exact : \
                 {\"questions\":[{\"question\":\"...\",\"options\":[\"A. ...\",\"B. ...\",\"C. ...\",\"D. ...\"],\"answerIndex\":0,\"page\":1,\"explanation\":\"...\"}]}"
            }
            StudioKind::Report => {
                "Rédige 4 fiches de révision structurées en français basées uniquement sur ces extraits. \
                 Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant/après, sans balises markdown) au format exact : \
                 {\"cards\":[{\"title\":\"...\",\"front\":\"Question ou concept clé\",\"back\":\"Explication précise\",\"page\":1}]}"
            }
            StudioKind::MindMap => {
                "Génère une carte mentale hiérarchique en français résumant les concepts du document. \
                 Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant/après, sans balises markdown) au format exact : \
                 {\"root\":\"Thème central\",\"branches\":[{\"title\":\"Branche\",\"page\":1,\"children\":[\"Sous-point 1\",\"Sous-point 2\"]}]}"
            }
            StudioKind::Podcast => {
                "Écris un court dialogue de révision en français, à deux voix (Léa et Marc), fondé uniquement sur ces extraits. \
                 6 à 10 répliques, ton clair, sans invention. \
                 Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant/après, sans balises markdown) au format exact : \
                 {\"title\":\"Titre du podcast\",\"lines\":[{\"speaker\":\"Léa\",\"text\":\"...\"},{\"speaker\":\"Marc\",\"text\":\"...\"}]}"
            }
            StudioKind::Flashcards => {
                "Génère 8 flashcards de révision en français basées uniquement sur ces extraits. \
                 Réponds UNIQUEMENT avec un objet JSON valide (sans texte avant/après, sans balises markdown) au format exact : \
                 {\"cards\":[{\"title\":\"...\",\"front\":\"Question ou concept clé\",\"back\":\"Explication précise\",\"page\":1}]}"
            }
            StudioKind::Summary => {
                "Rédige une synthèse structurée en français (Markdown : titres ##, listes, définitions) \
                 fondée uniquement sur ces extraits. Termine par une section « À retenir »."
            }
            StudioKind::Docx => {
                "Rédige le contenu d'un document Word en français au format Markdown structuré \
                 (titres # et ##, paragraphes, listes), fondé uniquement sur ces extraits."
            }
            StudioKind::Pptx => {
                "Rédige le contenu d'une présentation en français au format Markdown : \
                 chaque diapositive commence par un titre « ## Titre » suivi de puces courtes, fondé uniquement sur ces extraits."
            }
            StudioKind::Xlsx => {
                "Produis un tableau de synthèse en français au format Markdown (tableau | Colonne | … |), \
                 fondé uniquement sur ces extraits. Une ligne par idée clé avec sa page."
            }
            StudioKind::Html => {
                "Génère une page HTML autonome et complète en français (<!doctype html>, <style> interne, \
                 aucun script) qui présente ces extraits de façon claire et pédagogique."
            }
            StudioKind::Pdf => {
                "Rédige le texte d'un document PDF en français, structuré en titres et paragraphes courts, \
                 fondé uniquement sur ces extraits."
            }
        };

        let json_kind = matches!(
            kind,
            StudioKind::Quiz
                | StudioKind::Report
                | StudioKind::MindMap
                | StudioKind::Podcast
                | StudioKind::Flashcards
        );
        let system_prompt = if json_kind {
            "Tu es Lectio Studio, un générateur pédagogique 100 % local et fidèle aux sources. Tu produis strictement du JSON valide."
        } else {
            "Tu es Lectio Studio, un générateur pédagogique 100 % local et fidèle aux sources. Tu réponds uniquement dans le format demandé."
        };
        let steer = prompt
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map_or_else(String::new, |value| format!("\nOrientation demandée : {value}"));
        let user_prompt = format!(
            "Document : {title}\n\nExtraits :\n{context}\nConsigne : {instruction}{steer}"
        );
        let raw = self.send_chat(system_prompt, &user_prompt)?;
        Ok(if json_kind {
            strip_json_fences(&raw)
        } else {
            raw.trim().to_owned()
        })
    }

    fn send_chat(&self, system_prompt: &str, user_prompt: &str) -> Result<String, CoreError> {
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
                        content: user_prompt,
                    },
                ],
                stream: false,
                keep_alive: CHAT_KEEP_ALIVE,
                options: OllamaOptions { num_ctx: 4096 },
            })
            .map_err(|err| CoreError::Llm(format!("modèle local indisponible : {err}")))?
            .into_json()
            .map_err(|err| CoreError::Llm(format!("réponse du modèle invalide : {err}")))?;

        Ok(resp.message.content.trim().to_owned())
    }
}

fn strip_json_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```json") {
        return rest.trim_end_matches("```").trim().to_owned();
    }
    if let Some(rest) = trimmed.strip_prefix("```") {
        return rest.trim_end_matches("```").trim().to_owned();
    }
    trimmed.to_owned()
}
