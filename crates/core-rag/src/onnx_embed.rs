//! Local ONNX embedding bundles (`model.onnx` + `tokenizer.json`) under `models_dir`.

use std::path::{Path, PathBuf};

use tokenizers::Tokenizer;
use tract_onnx::prelude::{
    tvec, Framework, InferenceModelExt, IntoTensor, Tensor, TractResult, TypedModel,
    TypedRunnableModel,
};

use crate::{CoreError, EmbedderSpec};

/// Folder name of the embedder shipped with Lectio.
pub const BUNDLED_EMBEDDER_NAME: &str = "multilingual-e5-small";
/// Model id (`onnx:<folder>`) of the bundled embedder.
pub const BUNDLED_EMBEDDER_ID: &str = "onnx:multilingual-e5-small";

/// One ONNX embedding bundle discovered on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnnxEmbedderInfo {
    /// Folder name used as model id (`onnx:<name>`).
    pub id: String,
    /// Directory that holds `model.onnx` and `tokenizer.json`.
    pub path: PathBuf,
}

/// Lists ONNX embedding folders (must contain both `model.onnx` and `tokenizer.json`).
#[must_use]
pub fn discover_onnx_embedders(models_dir: &Path) -> Vec<OnnxEmbedderInfo> {
    let Ok(entries) = std::fs::read_dir(models_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if path.join("model.onnx").is_file() && path.join("tokenizer.json").is_file() {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("onnx")
                .to_owned();
            out.push(OnnxEmbedderInfo {
                id: format!("onnx:{name}"),
                path,
            });
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Runnable local ONNX embedder (mean pooling + L2).
pub struct OnnxEmbedder {
    spec: EmbedderSpec,
    tokenizer: Tokenizer,
    model: TypedRunnableModel<TypedModel>,
}

impl OnnxEmbedder {
    /// Loads a bundle from `dir` (`model.onnx` + `tokenizer.json`).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if the files cannot be read or the graph cannot be prepared.
    pub fn open(dir: &Path) -> Result<Self, CoreError> {
        let onnx_path = dir.join("model.onnx");
        let tok_path = dir.join("tokenizer.json");
        if !onnx_path.is_file() || !tok_path.is_file() {
            return Err(CoreError::Llm(
                "bundle ONNX incomplet (model.onnx + tokenizer.json requis)".to_owned(),
            ));
        }
        let tokenizer = Tokenizer::from_file(&tok_path)
            .map_err(|err| CoreError::Llm(format!("tokenizer ONNX illisible : {err}")))?;
        let model = load_model(&onnx_path)
            .map_err(|err| CoreError::Llm(format!("graphe ONNX illisible : {err}")))?;
        let name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("onnx");
        Ok(Self {
            spec: EmbedderSpec::onnx(format!("onnx:{name}")),
            tokenizer,
            model,
        })
    }

    /// Spec of this embedder.
    #[must_use]
    pub fn spec(&self) -> &EmbedderSpec {
        &self.spec
    }

    /// Embeds texts (document prefix, L2-normalized).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if tokenization or inference fails.
    pub fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, CoreError> {
        let prefixed: Vec<String> = texts
            .iter()
            .map(|text| format!("{}{text}", self.spec.document_prefix))
            .collect();
        self.embed_raw(&prefixed)
    }

    /// Embeds a query (query prefix, L2-normalized).
    ///
    /// # Errors
    ///
    /// Returns [`CoreError::Llm`] if tokenization or inference fails.
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>, CoreError> {
        let prefixed = format!("{}{text}", self.spec.query_prefix);
        let mut out = self.embed_raw(&[prefixed])?;
        Ok(out.pop().unwrap_or_default())
    }

    fn embed_raw(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, CoreError> {
        let mut vectors = Vec::with_capacity(texts.len());
        for text in texts {
            let encoding = self
                .tokenizer
                .encode(text.as_str(), true)
                .map_err(|err| CoreError::Llm(format!("tokenisation ONNX : {err}")))?;
            let ids: Vec<i64> = encoding.get_ids().iter().map(|id| i64::from(*id)).collect();
            let mask: Vec<i64> = encoding
                .get_attention_mask()
                .iter()
                .map(|id| i64::from(*id))
                .collect();
            let types: Vec<i64> = encoding
                .get_type_ids()
                .iter()
                .map(|id| i64::from(*id))
                .collect();
            let seq = ids.len();
            let output = run_model(&self.model, &ids, &mask, &types, seq)?;
            vectors.push(mean_pool_l2(&output, &mask)?);
        }
        Ok(vectors)
    }
}

fn run_model(
    model: &TypedRunnableModel<TypedModel>,
    ids: &[i64],
    mask: &[i64],
    types: &[i64],
    seq: usize,
) -> Result<Tensor, CoreError> {
    let three = model.run(tvec!(
        tensor_ix64(ids, seq)?.into(),
        tensor_ix64(mask, seq)?.into(),
        tensor_ix64(types, seq)?.into()
    ));
    let ran = match three {
        Ok(values) => values,
        Err(_) => model
            .run(tvec!(
                tensor_ix64(ids, seq)?.into(),
                tensor_ix64(mask, seq)?.into()
            ))
            .map_err(|err| CoreError::Llm(format!("inférence ONNX : {err}")))?,
    };
    let value = ran
        .into_iter()
        .next()
        .ok_or_else(|| CoreError::Llm("sortie ONNX vide".to_owned()))?;
    Ok(value.into_tensor())
}

fn tensor_ix64(values: &[i64], seq: usize) -> Result<Tensor, CoreError> {
    Tensor::from_shape(&[1, seq], values)
        .map_err(|err| CoreError::Llm(format!("tenseur ONNX : {err}")))
}

fn load_model(path: &Path) -> TractResult<TypedRunnableModel<TypedModel>> {
    tract_onnx::onnx()
        .model_for_path(path)?
        .into_optimized()?
        .into_runnable()
}

fn mean_pool_l2(tensor: &Tensor, mask: &[i64]) -> Result<Vec<f32>, CoreError> {
    let slice = tensor
        .as_slice::<f32>()
        .map_err(|err| CoreError::Llm(format!("sortie ONNX non f32 : {err}")))?;
    let shape = tensor.shape();
    if shape.len() < 2 {
        return Err(CoreError::Llm("sortie ONNX inattendue".to_owned()));
    }
    let (seq, dim) = if shape.len() == 3 {
        (shape[1], shape[2])
    } else {
        (shape[0], shape[1])
    };
    let mut acc = vec![0.0_f32; dim];
    let mut count = 0.0_f32;
    for (i, flag) in mask.iter().take(seq).enumerate() {
        if *flag == 0 {
            continue;
        }
        count += 1.0;
        let offset = if shape.len() == 3 { i * dim } else { i * dim };
        for d in 0..dim {
            acc[d] += slice.get(offset + d).copied().unwrap_or(0.0);
        }
    }
    if count > 0.0 {
        for value in &mut acc {
            *value /= count;
        }
    }
    let norm = acc.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 0.0 {
        for value in &mut acc {
            *value /= norm;
        }
    }
    Ok(acc)
}

impl EmbedderSpec {
    /// Spec for a local ONNX bundle identified by `onnx:<folder>`.
    #[must_use]
    pub fn onnx(id: impl Into<String>) -> Self {
        let id = id.into();
        let (query_prefix, document_prefix, dimensions) = if id.contains("e5") {
            ("query: ".to_owned(), "passage: ".to_owned(), Some(384))
        } else if id.contains("bge") {
            (
                "Represent this sentence for searching relevant passages: ".to_owned(),
                String::new(),
                Some(384),
            )
        } else {
            (String::new(), String::new(), None)
        };
        Self {
            id,
            provider: "onnx".to_owned(),
            dimensions,
            query_prefix,
            document_prefix,
            batch: 8,
            normalize: true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::discover_onnx_embedders;

    #[test]
    fn discover_requires_model_and_tokenizer() {
        let dir = std::env::temp_dir().join(format!("lectio-onnx-{}", std::process::id()));
        let bundle = dir.join("e5-small");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&bundle).expect("temp onnx dir");
        std::fs::write(bundle.join("model.onnx"), b"x").expect("model stub");
        assert!(discover_onnx_embedders(&dir).is_empty());
        std::fs::write(bundle.join("tokenizer.json"), b"{}").expect("tokenizer stub");
        let found = discover_onnx_embedders(&dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "onnx:e5-small");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
