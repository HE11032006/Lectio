import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { motion } from "framer-motion";
import { useEffect, useState, type ReactNode } from "react";

const TESSERACT_GUIDE_URL = "https://github.com/UB-Mannheim/tesseract/wiki";
const WHISPER_GUIDE_URL = "https://github.com/openai/whisper#setup";

async function openExternalGuide(url: string) {
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export type SettingsTabKey =
  | "general"
  | "appearance"
  | "profile"
  | "chat-models"
  | "image-models"
  | "audio-models"
  | "embedding-model"
  | "studio"
  | "resources"
  | "storage"
  | "office-support"
  | "network"
  | "plugins"
  | "license"
  | "report-issue"
  | "access"
  | "about";

export type LocalModelInfo = {
  name: string;
  size: number;
  capabilities?: string[];
};

type ModelCatalogEntry = {
  id: string;
  label: string;
  size: string;
  description: string;
  tags: string[];
};

const CHAT_MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: "qwen2.5:3b",
    label: "Qwen 2.5 3B",
    size: "~2 Go",
    description: "Rapide et multilingue, adapté aux réponses courtes sur des cours en français.",
    tags: ["Recommandé", "Rapide", "Multilingue"],
  },
  {
    id: "qwen2.5vl:3b",
    label: "Qwen 2.5 VL 3B",
    size: "~3 Go",
    description: "Modèle multimodal : peut aussi lire les images et les captures de pages.",
    tags: ["Vision", "Multilingue"],
  },
  {
    id: "gemma3:4b",
    label: "Gemma 3 4B",
    size: "~3.3 Go",
    description: "Bon équilibre entre qualité de rédaction et taille mémoire.",
    tags: ["Vision", "Multilingue"],
  },
  {
    id: "llama3.2:3b",
    label: "Llama 3.2 3B",
    size: "~2 Go",
    description: "Léger et rapide pour la synthèse de passages.",
    tags: ["Rapide"],
  },
  {
    id: "mistral:7b",
    label: "Mistral 7B",
    size: "~4.1 Go",
    description: "Plus précis sur les réponses longues, demande davantage de RAM.",
    tags: ["Qualité", "7B"],
  },
  {
    id: "deepseek-r1:7b",
    label: "DeepSeek R1 7B",
    size: "~4.7 Go",
    description: "Raisonnement pas à pas pour les questions complexes.",
    tags: ["Raisonnement", "7B"],
  },
];

const EMBEDDING_MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: "bge-m3",
    label: "BGE-M3",
    size: "~1.2 Go",
    description: "Modèle d'embedding multilingue (dont le français), retenu par défaut par Lectio.",
    tags: ["Recommandé", "Multilingue"],
  },
  {
    id: "nomic-embed-text",
    label: "Nomic Embed Text",
    size: "~274 Mo",
    description: "Léger et rapide, surtout optimisé pour l'anglais.",
    tags: ["Léger"],
  },
  {
    id: "mxbai-embed-large",
    label: "mxbai Embed Large",
    size: "~670 Mo",
    description: "Recherche sémantique plus fine, un peu plus lourd à charger.",
    tags: ["Qualité"],
  },
  {
    id: "all-minilm",
    label: "All MiniLM",
    size: "~46 Mo",
    description: "Très léger pour les machines modestes.",
    tags: ["Très léger"],
  },
  {
    id: "snowflake-arctic-embed",
    label: "Snowflake Arctic Embed",
    size: "~274 Mo",
    description: "Optimisé pour la recherche documentaire.",
    tags: ["Recherche"],
  },
];

export function isEmbeddingModel(model: { name: string; capabilities?: string[] }): boolean {
  if (model.name.startsWith("onnx:")) return true;
  const caps = (model.capabilities ?? []).map((cap) => cap.toLowerCase());
  if (caps.includes("embedding")) return true;
  return /embed|bge|minilm|mxbai|snowflake/i.test(model.name);
}

function formatModelSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "-";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} Go`;
  return `${Math.round(mb)} Mo`;
}

function capabilityLabels(model: LocalModelInfo): string[] {
  const caps = (model.capabilities ?? []).map((cap) => cap.toLowerCase());
  const labels: string[] = [];
  if (caps.includes("vision")) labels.push("Vision");
  if (caps.includes("tools")) labels.push("Outils");
  if (caps.includes("thinking")) labels.push("Raisonnement");
  if (caps.includes("embedding")) labels.push("Embedding");
  if (caps.includes("completion") && labels.length === 0) labels.push("Texte");
  return labels;
}

export const primaryButton =
  "shrink-0 inline-flex items-center justify-center gap-1.5 rounded-sm bg-light-primary px-3.5 py-2 font-body text-[13px] leading-5 font-medium text-light-on-primary hover:bg-light-primary-container transition-colors disabled:opacity-50 disabled:cursor-default";

export const secondaryButton =
  "shrink-0 inline-flex items-center justify-center gap-1.5 rounded-sm border border-light-outline-variant bg-light-surface-container-lowest px-3.5 py-2 font-body text-[13px] leading-5 font-medium text-light-on-surface hover:bg-light-surface-container transition-colors disabled:opacity-50 disabled:cursor-default";

export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 inline-flex items-center rounded-sm border border-light-outline-variant px-1.5 py-0.5 font-body text-[11px] leading-4 text-light-on-surface-variant">
      {children}
    </span>
  );
}

export function ModelSettingsPanel({
  kind,
  activeModel,
  onSelect,
  localModels,
  modelsLoading,
  modelsError,
  onRefresh,
  pullingModel,
  pullError,
  pullPercent = 0,
  pullStatus = "",
  onPull,
  showEngineStatus = true,
}: {
  kind: "chat" | "embedding";
  activeModel: string;
  onSelect: (model: string) => void;
  localModels: LocalModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  onRefresh: () => void;
  pullingModel: string | null;
  pullError: string | null;
  pullPercent?: number;
  pullStatus?: string;
  onPull: (model: string) => void;
  showEngineStatus?: boolean;
}) {
  const catalog = kind === "chat" ? CHAT_MODEL_CATALOG : EMBEDDING_MODEL_CATALOG;
  const installed = localModels.filter((model) =>
    kind === "embedding" ? isEmbeddingModel(model) : !isEmbeddingModel(model)
  );
  const installedByName = new Map(localModels.map((model) => [model.name, model]));
  const activeInstalled = installedByName.has(activeModel);
  const activeLabel = kind === "chat" ? "Modèle de chat actif" : "Modèle d’embedding actif";

  return (
    <div className="flex flex-col">
      {showEngineStatus && (
        <div className="flex items-start justify-between gap-8 py-5 border-b border-light-outline-variant">
          <div className="min-w-0">
            <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
              {kind === "embedding" ? "Moteur local · Ollama / ONNX" : "Moteur local · Ollama"}
            </p>
            <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
              {modelsLoading
                ? "Vérification du moteur en cours…"
                : modelsError
                  ? "Injoignable sur localhost:11434. Démarrez Ollama, puis vérifiez à nouveau."
                  : `${localModels.length} modèle(s) détecté(s) sur cet appareil.`}
            </p>
            {modelsError && !modelsLoading && (
              <p className="mt-1 font-mono text-[11px] leading-4 text-light-on-surface-variant break-words">
                {modelsError}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={modelsLoading}
            className={secondaryButton}
          >
            {modelsLoading ? "Vérification…" : "Vérifier"}
          </button>
        </div>
      )}

      <div className="mt-4 p-4 rounded-xl border border-light-outline-variant/60 bg-light-surface-container-low/50 flex flex-col gap-1.5">
        <span className="font-label text-[11px] font-semibold uppercase tracking-wider text-light-primary">
          {activeLabel}
        </span>
        <p className="font-mono text-[14px] leading-5 font-semibold text-light-on-surface break-words">
          {activeModel || "Non défini"}
        </p>
        <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
          {activeInstalled
            ? activeModel === "onnx:multilingual-e5-small"
              ? "Livré avec Lectio (tract, CPU). Indexation et recherche sans Ollama."
              : activeModel.startsWith("onnx:")
                ? "Bundle ONNX détecté (model.onnx + tokenizer.json)."
                : "Installé et détecté sur cet appareil."
            : kind === "embedding"
              ? "Ce modèle n’est pas détecté (Ollama ou bundle ONNX). Installez-le ou choisissez-en un autre."
              : "Ce modèle n’est pas détecté dans Ollama. Installez-le ci-dessous ou choisissez-en un autre."}
        </p>
      </div>

      <div className="pt-6 pb-2">
        <p className="font-label text-[11px] font-semibold uppercase tracking-wider text-light-primary">
          Détectés sur cet appareil
        </p>
        <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
          {kind === "embedding"
            ? "Modèles Ollama et bundles ONNX (sous-dossier avec model.onnx et tokenizer.json)."
            : "Modèles trouvés automatiquement dans Ollama."}
        </p>
      </div>

      {installed.length === 0 ? (
        <p className="p-4 rounded-xl border border-light-outline-variant/50 bg-light-surface-container-low/40 font-body text-[13px] leading-5 text-light-on-surface-variant">
          {kind === "chat"
            ? "Aucun modèle de chat installé dans Ollama."
            : "Aucun modèle d’embedding : démarrez Ollama, ou placez un bundle ONNX (model.onnx + tokenizer.json) dans le dossier des modèles."}
        </p>
      ) : (
        <div className="flex flex-col rounded-xl border border-light-outline-variant/60 bg-light-surface-container-low/40 px-4">
          {installed.map((model) => {
            const labels = capabilityLabels(model);
            const isActive = activeModel === model.name;
            return (
              <div
                key={model.name}
                className="flex items-start justify-between gap-8 py-4 border-b border-light-outline-variant last:border-b-0"
              >
                <div className="min-w-0">
                  <div className="flex items-baseline gap-3 flex-wrap">
                    <span className="font-mono text-[12px] leading-5 text-light-on-surface break-all">
                      {model.name}
                    </span>
                    <span className="font-body text-[12px] leading-5 text-light-on-surface-variant">
                      {formatModelSize(model.size)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(labels.length > 0 ? labels : ["Détecté"]).map((label) => (
                      <Tag key={label}>{label}</Tag>
                    ))}
                  </div>
                </div>
                {isActive ? (
                  <span className="shrink-0 font-body text-[13px] leading-5 text-light-primary">
                    Actif
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelect(model.name)}
                    className={secondaryButton}
                  >
                    Utiliser
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="pt-7 pb-2">
        <p className="font-label text-[11px] font-semibold uppercase tracking-wider text-light-primary">
          Catalogue de modèles
        </p>
        <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
          Téléchargés localement via Ollama. Relancez la détection après une installation.
        </p>
        {pullingModel && (
          <div className="mt-3 flex flex-col gap-1.5">
            <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
              Téléchargement de {pullingModel} — {Math.round(pullPercent)} %
              {pullStatus ? ` · ${pullStatus}` : ""}
            </p>
            <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
              <div
                className="h-full bg-light-primary transition-[width] duration-200"
                style={{ width: `${Math.min(100, Math.max(2, pullPercent))}%` }}
              />
            </div>
          </div>
        )}
        {pullError && (
          <p role="alert" className="mt-3 font-body text-[13px] leading-5 text-light-error">
            {pullError}
          </p>
        )}
      </div>

      <div className="flex flex-col rounded-xl border border-light-outline-variant/60 bg-light-surface-container-low/40 px-4">
        {catalog.map((entry) => {
          const installedEntry = installedByName.has(entry.id);
          const isActive = activeModel === entry.id;
          const isPulling = pullingModel === entry.id;
          return (
            <div
              key={entry.id}
              className="flex flex-col gap-3 py-5 border-b border-light-outline-variant last:border-b-0 sm:flex-row sm:items-start sm:justify-between sm:gap-8"
            >
              <div className="min-w-0">
                <div className="flex items-baseline gap-3 flex-wrap">
                  <span className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                    {entry.label}
                  </span>
                  <span className="font-mono text-[11px] leading-4 text-light-on-surface-variant">
                    {entry.id}
                  </span>
                  <span className="font-body text-[12px] leading-5 text-light-on-surface-variant">
                    {entry.size}
                  </span>
                </div>
                <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                  {entry.description}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {entry.tags.map((tag) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </div>
              </div>
              <div className="shrink-0">
                {installedEntry ? (
                  isActive ? (
                    <span className="font-body text-[13px] leading-5 text-light-primary">Actif</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelect(entry.id)}
                      className={secondaryButton}
                    >
                      Utiliser
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => onPull(entry.id)}
                    disabled={pullingModel !== null}
                    className={primaryButton}
                  >
                    {isPulling && (
                      <span className="material-symbols-outlined animate-spin text-[15px]" aria-hidden="true">
                        progress_activity
                      </span>
                    )}
                    {isPulling ? "Téléchargement…" : "Télécharger"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SettingsDialog({
  initialTab = "general",
  chatModel,
  setChatModel,
  embedModel,
  setEmbedModel,
  username,
  setUsername,
  theme,
  setTheme,
  capabilities,
  onRecheckCapabilities,
  storageStats,
  onPersistSetting,
  onLocalModelsDetected,
  close,
}: {
  initialTab?: SettingsTabKey;
  chatModel: string;
  setChatModel: (model: string) => void;
  embedModel: string;
  setEmbedModel: (model: string) => void;
  username: string;
  setUsername: (name: string) => void;
  theme: "light" | "dark";
  setTheme: (next: "light" | "dark") => void;
  capabilities: {
    ocrAvailable: boolean;
    audioStudioAvailable: boolean;
    whisperAvailable?: boolean;
    ollamaAvailable?: boolean;
  };
  onRecheckCapabilities?: () => void;
  storageStats: { dataDir: string; totalBytes: number; documentCount: number } | null;
  onPersistSetting: (key: string, value: string) => void;
  onLocalModelsDetected: (models: LocalModelInfo[]) => void;
  close: () => void;
}) {
  const [tab, setTab] = useState<SettingsTabKey>(initialTab);
  const [rowIndices, setRowIndices] = useState<Record<string, number>>({});
  const [localModels, setLocalModels] = useState<LocalModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [pullPercent, setPullPercent] = useState(0);
  const [pullStatus, setPullStatus] = useState("");
  const [pullError, setPullError] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateStatus, setUpdateStatus] = useState<
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "result"; text: string; available: boolean }
    | { kind: "error"; text: string }
  >({ kind: "idle" });
  const [reindexing, setReindexing] = useState(false);
  const [reindexMessage, setReindexMessage] = useState<string | null>(null);
  const [reindexError, setReindexError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const refreshLocalModels = async () => {
    if (!isTauri()) {
      setLocalModels([]);
      setModelsError("Détection disponible uniquement dans l’application desktop.");
      return;
    }
    setModelsLoading(true);
    setModelsError(null);
    try {
      const models = await invoke<LocalModelInfo[]>("list_local_models");
      setLocalModels(models);
      onLocalModelsDetected(models);
    } catch (err) {
      setLocalModels([]);
      setModelsError(String(err));
    } finally {
      setModelsLoading(false);
    }
  };

  useEffect(() => {
    void refreshLocalModels();
    if (isTauri()) {
      void invoke<string>("app_version")
        .then(setAppVersion)
        .catch(() => undefined);
      const unlisten = listen<{
        model: string;
        status: string;
        percent: number;
      }>("pull-progress", (event) => {
        setPullPercent(event.payload.percent);
        setPullStatus(event.payload.status);
      });
      return () => {
        void unlisten.then((fn) => fn());
      };
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePullModel = async (model: string) => {
    if (!isTauri()) {
      setPullError("Téléchargement disponible uniquement dans l’application desktop.");
      return;
    }
    setPullingModel(model);
    setPullPercent(0);
    setPullStatus("préparation");
    setPullError(null);
    try {
      await invoke("pull_local_model", { model });
      setPullPercent(100);
      await refreshLocalModels();
    } catch (err) {
      setPullError(String(err));
    } finally {
      setPullingModel(null);
      setPullStatus("");
    }
  };

  const handleCheckUpdates = async () => {
    if (!isTauri()) {
      setUpdateStatus({
        kind: "error",
        text: "Vérification disponible uniquement dans l’application desktop.",
      });
      return;
    }
    setUpdateStatus({ kind: "checking" });
    try {
      const result = await invoke<{
        currentVersion: string;
        latestVersion: string | null;
        updateAvailable: boolean;
        releaseUrl: string | null;
      }>("check_for_updates");
      if (result.updateAvailable && result.latestVersion) {
        setUpdateStatus({
          kind: "result",
          available: true,
          text: `Version ${result.latestVersion} disponible${result.releaseUrl ? ` - ${result.releaseUrl}` : ""}`,
        });
      } else if (result.latestVersion) {
        setUpdateStatus({
          kind: "result",
          available: false,
          text: `Lectio est à jour (v${result.currentVersion}).`,
        });
      } else {
        setUpdateStatus({
          kind: "result",
          available: false,
          text: `Aucune release publiée pour l’instant, ou dépôt inaccessible (version actuelle v${result.currentVersion}).`,
        });
      }
    } catch (err) {
      setUpdateStatus({ kind: "error", text: String(err) });
    }
  };

  const handleReindexAll = async () => {
    if (!isTauri()) {
      setReindexError("Réindexation disponible uniquement dans l’application desktop.");
      return;
    }
    setReindexing(true);
    setReindexMessage(null);
    setReindexError(null);
    try {
      const total = await invoke<number>("reindex_all_documents_vectors");
      setReindexMessage(`${total} passage(s) réindexé(s) avec ${embedModel}.`);
      await refreshLocalModels();
    } catch (err) {
      setReindexError(String(err));
    } finally {
      setReindexing(false);
    }
  };

  const sections: Record<
    SettingsTabKey,
    {
      title: string;
      desc: string;
      rows: { title: string; desc: string; options: string[]; primary?: boolean }[];
    }
  > = {
    general: {
      title: "Général",
      desc: "Réglez la langue de l’interface, le comportement à l’ouverture et l’affichage automatique des pages citées dans vos cours.",
      rows: [
        { title: "Langue de l’interface", desc: "Français uniquement dans cette version.", options: ["Français"] },
        { title: "À l’ouverture de Lectio", desc: "Afficher la liste de mes notebooks ou reprendre le dernier cours", options: ["Mes notebooks", "Dernier cours"] },
        { title: "Aperçu automatique de la page citée", desc: "Ouvrir la miniature du PDF dès qu’une citation est sélectionnée", options: ["Activé", "Désactivé"], primary: true },
        { title: "Mises à jour", desc: "Vérification manuelle dans l’onglet À propos - aucune requête automatique.", options: ["Ouvrir"] },
      ],
    },
    appearance: {
      title: "Apparence",
      desc: "Choisissez le thème visuel de Lectio sur votre poste de travail.",
      rows: [
        {
          title: "Thème de l’application",
          desc: theme === "light" ? "Sauge & Papier (clair)" : "Sauge & Nuit (sombre)",
          options: ["Clair", "Sombre"],
          primary: true,
        },
        {
          title: "Densité de l’interface",
          desc: "Espacement des cartes et des panneaux latéraux",
          options: ["Confortable", "Compacte"],
        },
      ],
    },
    profile: {
      title: "Profil local",
      desc: "Définissez votre nom d’affichage local. Aucune donnée n’est synchronisée en ligne.",
      rows: [],
    },
    "chat-models": {
      title: "Modèles de chat",
      desc: "Détectez vos modèles locaux via Ollama, téléchargez-en un depuis le catalogue et choisissez celui qui répond dans le chat.",
      rows: [],
    },
    "image-models": {
      title: "Modèles d’image",
      desc: "Aucun moteur d’image local n’est branché. Les formats Image / Infographie du Studio restent indisponibles.",
      rows: [],
    },
    "audio-models": {
      title: "Modèles audio",
      desc: "Synthèse vocale et transcription locales pour le Podcast Studio.",
      rows: [
        {
          title: "Whisper + FFmpeg",
          desc: capabilities.audioStudioAvailable ? "Outils détectés et prêts" : "Non détectés sur cet appareil",
          options: [capabilities.audioStudioAvailable ? "Actif" : "Guide"],
          primary: true,
        },
      ],
    },
    "embedding-model": {
      title: "Modèle d’embedding",
      desc: "Modèle utilisé pour indexer vos PDF et rechercher sémantiquement. Changer de modèle demande de réindexer les documents existants.",
      rows: [],
    },
    studio: {
      title: "Studio & Modules",
      desc: "Configurez les modules utilisés par les outils du Studio dans le chat (Fiches, Quiz, Carte mentale, Podcast, export PDF).",
      rows: [
        {
          title: "Studio Audio / Vidéo (Whisper + FFmpeg)",
          desc: capabilities.audioStudioAvailable
            ? "Outils locaux détectés et prêts pour les résumés audio"
            : "Whisper et FFmpeg non détectés sur cet appareil",
          options: capabilities.audioStudioAvailable
            ? ["Actif"]
            : ["Guide d’installation", "Revérifier"],
          primary: true,
        },
        {
          title: "Export PDF & Fiches structurées",
          desc: "Format de mise en page des artefacts générés dans le Studio",
          options: ["Standard A4", "Compact"],
        },
        {
          title: "OCR pages scannées (Tesseract)",
          desc: capabilities.ocrAvailable ? "Tesseract disponible dans le PATH" : "Non détecté dans le PATH Windows",
          options: capabilities.ocrAvailable ? ["Activé"] : ["Guide d’installation", "Revérifier"],
        },
      ],
    },
    network: {
      title: "Réseau",
      desc: "Lectio ne quitte pas cet appareil. Pas de recherche web, pas de compte distant.",
      rows: [],
    },
    plugins: {
      title: "Plugins",
      desc: "Cette version n’installe aucun plugin tiers.",
      rows: [],
    },
    license: {
      title: "Licence",
      desc: "Lectio Desktop fonctionne avec une licence locale, sans compte ni télémétrie.",
      rows: [
        { title: "Licence locale", desc: "Active sur cet appareil", options: ["Active"], primary: true },
      ],
    },
    access: {
      title: "Accès",
      desc: "Un seul utilisateur local : aucune donnée ne quitte cet appareil.",
      rows: [
        { title: "Utilisateur local", desc: username || "Profil local sans compte", options: ["Cet appareil uniquement"], primary: true },
      ],
    },
    resources: {
      title: "Ressources",
      desc: "Ce que Lectio utilise vraiment sur cette machine — rien n’est simulé.",
      rows: [],
    },
    storage: {
      title: "Stockage",
      desc: "Dossier bibliothèque (SQLite, PDF gérés, cache d’aperçus). Changer d’emplacement n’y déplace pas les fichiers déjà importés.",
      rows: [],
    },
    "office-support": {
      title: "Prise en charge d’Office",
      desc: "Lectio n’embarque pas LibreOffice. Word et PDF du Studio sont générés localement sans suite Office.",
      rows: [],
    },
    "report-issue": {
      title: "Signaler un bug",
      desc: "Exportez un journal technique anonymisé (sans aucun contenu de vos PDF).",
      rows: [],
    },
    about: {
      title: "À propos",
      desc: "Lectio - votre carnet de cours IA local, conçu pour retrouver et vérifier chaque passage cité dans vos PDF.",
      rows: [],
    },
  };

  const navGroups: { group: string; items: { id: SettingsTabKey; icon: string; label: string }[] }[] = [
    {
      group: "Paramètres",
      items: [
        { id: "general", icon: "settings", label: "Général" },
        { id: "appearance", icon: "palette", label: "Apparence" },
        { id: "profile", icon: "person", label: "Nom & Profil" },
      ],
    },
    {
      group: "Modèles",
      items: [
        { id: "chat-models", icon: "chat", label: "Modèles de chat" },
        { id: "image-models", icon: "image", label: "Modèles d’image" },
        { id: "audio-models", icon: "audio_file", label: "Modèles audio" },
        { id: "embedding-model", icon: "memory", label: "Embedding" },
        { id: "studio", icon: "tune", label: "Studio" },
      ],
    },
    {
      group: "Système",
      items: [
        { id: "resources", icon: "memory", label: "Ressources" },
        { id: "storage", icon: "hard_drive", label: "Stockage" },
        { id: "office-support", icon: "description", label: "Office" },
        { id: "network", icon: "language", label: "Réseau" },
        { id: "plugins", icon: "extension", label: "Plugins" },
      ],
    },
    {
      group: "Application",
      items: [
        { id: "license", icon: "verified", label: "Licence" },
        { id: "access", icon: "lock", label: "Accès" },
        { id: "report-issue", icon: "bug_report", label: "Signaler un bug" },
        { id: "about", icon: "info", label: "À propos" },
      ],
    },
  ];

  const activeSection = sections[tab];

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-40 flex items-center justify-center p-gutter-lg"
    >
      <div
        onClick={close}
        aria-hidden="true"
        style={{ backdropFilter: "blur(3px)", WebkitBackdropFilter: "blur(3px)" }}
        className="fixed inset-0 bg-light-on-surface/20 backdrop-blur-[3px]"
      />

      <motion.main
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-section-title"
        className="relative z-10 w-full max-w-[1040px] h-[min(86vh,760px)] bg-light-surface-container-lowest rounded-sm border border-light-outline-variant shadow-sm overflow-hidden flex"
      >
        <aside className="w-56 shrink-0 border-r border-light-outline-variant bg-light-surface-container-lowest px-3 py-7 nav-scroll overflow-y-auto">
          <p className="px-2 mb-6 font-body text-[15px] leading-6 font-semibold text-light-on-surface">
            Paramètres
          </p>
          <div className="flex flex-col gap-gutter-lg">
            {navGroups.map((g) => (
              <section key={g.group}>
                <h2 className="px-2 mb-2 font-body text-[12px] leading-4 text-light-on-surface-variant">
                  {g.group}
                </h2>
                <nav className="flex flex-col">
                  {g.items.map((item) => {
                    const selected = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTab(item.id)}
                        aria-current={selected ? "page" : undefined}
                        className={`w-full flex items-center gap-2.5 px-2 py-2 rounded-sm font-body text-[13px] leading-5 text-left transition-colors ${
                          selected
                            ? "font-medium bg-light-surface-container text-light-on-surface"
                            : "text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface"
                        }`}
                      >
                        <span
                          className={`material-symbols-outlined text-[16px] ${
                            selected ? "text-light-on-surface" : "text-light-on-surface-variant"
                          }`}
                          aria-hidden="true"
                        >
                          {item.icon}
                        </span>
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </nav>
              </section>
            ))}
          </div>
        </aside>

        <section className="flex-1 min-w-0 bg-light-surface-container-lowest relative flex flex-col">
          <button
            type="button"
            onClick={close}
            aria-label="Fermer les paramètres"
            className="absolute top-5 right-5 z-10 w-8 h-8 rounded-sm flex items-center justify-center text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
          </button>

          <div className="flex-1 overflow-y-auto px-10 py-10 pr-16 nav-scroll">
            <div className="max-w-2xl flex flex-col gap-8">
              <header className="flex flex-col gap-2">
                <h1 id="settings-section-title" className="font-body text-[20px] leading-7 font-semibold text-light-on-surface">
                  {activeSection.title}
                </h1>
                <p className="font-body text-[13px] leading-5 text-light-on-surface-variant max-w-xl">
                  {activeSection.desc}
                </p>
              </header>

              {tab === "profile" && (
                <div className="py-5 border-b border-light-outline-variant flex flex-col gap-2">
                  <label htmlFor="settings-username" className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                    Nom ou pseudonyme
                  </label>
                  <input
                    id="settings-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Ex. Euloge"
                    className="w-full max-w-sm px-3 py-2 rounded-sm bg-light-surface-container-lowest border border-light-outline-variant font-body text-[14px] leading-5 text-light-on-surface focus:border-light-primary focus:outline-none"
                  />
                </div>
              )}

              {tab === "chat-models" && (
                <ModelSettingsPanel
                  kind="chat"
                  activeModel={chatModel}
                  onSelect={setChatModel}
                  localModels={localModels}
                  modelsLoading={modelsLoading}
                  modelsError={modelsError}
                  onRefresh={() => void refreshLocalModels()}
                  pullingModel={pullingModel}
                  pullError={pullError}
                  pullPercent={pullPercent}
                  pullStatus={pullStatus}
                  onPull={(model) => void handlePullModel(model)}
                />
              )}

              {tab === "embedding-model" && (
                <>
                  <ModelSettingsPanel
                    kind="embedding"
                    activeModel={embedModel}
                    onSelect={setEmbedModel}
                    localModels={localModels}
                    modelsLoading={modelsLoading}
                    modelsError={modelsError}
                    onRefresh={() => void refreshLocalModels()}
                    pullingModel={pullingModel}
                    pullError={pullError}
                    pullPercent={pullPercent}
                    pullStatus={pullStatus}
                    onPull={(model) => void handlePullModel(model)}
                  />
                  <div className="flex flex-col gap-3 py-5 border-b border-light-outline-variant">
                    <div>
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Réindexer la bibliothèque
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Changer de modèle d’embedding ne met pas à jour les vecteurs des documents déjà importés. Relancez l’indexation pour qu’ils utilisent {embedModel}. Lectio embarque <span className="font-mono">onnx:multilingual-e5-small</span> (tract, CPU, ~130 Mo) : l’indexation et la recherche marchent sans Ollama. Le chat, lui, a toujours besoin d’Ollama.
                      </p>
                    </div>
                    <div className="flex items-center gap-4 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void handleReindexAll()}
                        disabled={reindexing}
                        className={secondaryButton}
                      >
                        {reindexing ? "Réindexation en cours…" : "Réindexer tous les documents"}
                      </button>
                      {reindexMessage && (
                        <p role="status" className="font-body text-[13px] leading-5 text-light-primary">
                          {reindexMessage}
                        </p>
                      )}
                      {reindexError && (
                        <p role="alert" className="font-body text-[13px] leading-5 text-light-error">
                          {reindexError}
                        </p>
                      )}
                    </div>
                  </div>
                </>
              )}

              {tab === "about" && (
                <div className="flex flex-col">
                  <div className="flex items-start justify-between gap-8 py-5 border-b border-light-outline-variant">
                    <div className="min-w-0">
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Lectio Desktop
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Version {appVersion ?? "…"} · licence locale, toutes vos données restent sur cet appareil.
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        La vérification des mises à jour interroge GitHub uniquement lorsque vous cliquez.
                      </p>
                      {updateStatus.kind === "result" && (
                        <p
                          role="status"
                          className={`mt-3 font-body text-[13px] leading-5 break-words ${
                            updateStatus.available ? "text-light-primary" : "text-light-on-surface-variant"
                          }`}
                        >
                          {updateStatus.text}
                        </p>
                      )}
                      {updateStatus.kind === "error" && (
                        <p role="alert" className="mt-3 font-body text-[13px] leading-5 text-light-error break-words">
                          {updateStatus.text}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCheckUpdates()}
                      disabled={updateStatus.kind === "checking"}
                      className={secondaryButton}
                    >
                      {updateStatus.kind === "checking" ? "Recherche…" : "Rechercher des mises à jour"}
                    </button>
                  </div>
                </div>
              )}

              {(tab === "resources" ||
                tab === "storage" ||
                tab === "network" ||
                tab === "plugins" ||
                tab === "office-support" ||
                tab === "image-models" ||
                tab === "report-issue") && (
                <div className="flex flex-col gap-5">
                  {tab === "resources" && (
                    <ul className="flex flex-col gap-4 font-body text-[13px] leading-5 text-light-on-surface-variant">
                      <li>
                        <span className="font-medium text-light-on-surface">Chat et embeddings Ollama</span>
                        {" — "}le GPU ou le CPU est choisi par Ollama, pas par Lectio.
                      </li>
                      <li>
                        <span className="font-medium text-light-on-surface">Import PDF</span>
                        {" — "}un fichier à la fois, extraction synchrone (Pdfium + OCR si Tesseract est là).
                      </li>
                      <li>
                        <span className="font-medium text-light-on-surface">ONNX</span>
                        {" — "}tract sur CPU, sans DLL ONNX Runtime.
                      </li>
                    </ul>
                  )}
                  {tab === "storage" && (
                    <>
                      <p className="font-mono text-[13px] leading-5 text-light-on-surface break-all">
                        {storageStats?.dataDir ?? "dossier bibliothèque"}
                      </p>
                      <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                        {storageStats
                          ? `${(storageStats.totalBytes / (1024 * 1024)).toFixed(1)} Mo · ${storageStats.documentCount} PDF`
                          : "Base SQLite locale"}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={primaryButton}
                          onClick={() => {
                            if (!isTauri()) return;
                            void invoke<string>("open_library_dir")
                              .then(() => setStorageNotice(null))
                              .catch((err) => setStorageNotice(String(err)));
                          }}
                        >
                          Ouvrir le dossier
                        </button>
                        <button
                          type="button"
                          className={secondaryButton}
                          onClick={() => {
                            if (!isTauri()) return;
                            void invoke<number>("clear_page_cache")
                              .then((bytes) =>
                                setStorageNotice(
                                  bytes > 0
                                    ? `Cache vidé (${(bytes / (1024 * 1024)).toFixed(1)} Mo).`
                                    : "Aucun cache d’aperçus à vider."
                                )
                              )
                              .catch((err) => setStorageNotice(String(err)));
                          }}
                        >
                          Vider le cache d’aperçus
                        </button>
                      </div>
                      {storageNotice && (
                        <p role="status" className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                          {storageNotice}
                        </p>
                      )}
                    </>
                  )}
                  {tab === "network" && (
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Le bouton Web du chat est désactivé. Rien n’est envoyé hors de la machine.
                    </p>
                  )}
                  {tab === "plugins" && (
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Pas de magasin de plugins. Les outils (Studio, OCR, Whisper) sont des binaires locaux optionnels.
                    </p>
                  )}
                  {tab === "office-support" && (
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Pas de module LibreOffice à activer. L’export Word (docx) et PDF est déjà généré par Lectio.
                    </p>
                  )}
                  {tab === "image-models" && (
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Indisponible : aucun générateur d’images n’est installé avec Lectio.
                    </p>
                  )}
                  {tab === "report-issue" && (
                    <>
                      <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Le fichier ne contient que des compteurs et des noms de modèles, pas vos cours.
                      </p>
                      <button
                        type="button"
                        className={primaryButton}
                        onClick={() => {
                          if (!isTauri()) return;
                          void invoke<string>("export_diagnostics")
                            .then((path) => setStorageNotice(`Écrit dans ${path}`))
                            .catch((err) => setStorageNotice(String(err)));
                        }}
                      >
                        Exporter le diagnostic
                      </button>
                      {storageNotice && tab === "report-issue" && (
                        <p role="status" className="font-body text-[13px] leading-5 text-light-on-surface-variant break-all">
                          {storageNotice}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {tab !== "profile" &&
                tab !== "chat-models" &&
                tab !== "embedding-model" &&
                tab !== "about" &&
                tab !== "resources" &&
                tab !== "storage" &&
                tab !== "network" &&
                tab !== "plugins" &&
                tab !== "office-support" &&
                tab !== "image-models" &&
                tab !== "report-issue" &&
                activeSection.rows.map((row, idx) => {
                  const key = `${tab}-${idx}`;
                  const currentIdx = rowIndices[key] ?? 0;
                  const label =
                    tab === "appearance" && idx === 0
                      ? theme === "light"
                        ? "Clair"
                        : "Sombre"
                      : row.options[currentIdx];

                  return (
                    <div
                      key={row.title}
                      className="flex items-start justify-between gap-8 py-5 border-b border-light-outline-variant last:border-b-0"
                    >
                      <div className="min-w-0">
                        <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                          {row.title}
                        </p>
                        <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                          {row.desc}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (tab === "general" && row.title === "Mises à jour") {
                            setTab("about");
                            return;
                          }
                          if (tab === "general" && row.title.startsWith("Langue")) {
                            return;
                          }
                          if (row.title.includes("Tesseract")) {
                            const action = row.options[currentIdx];
                            if (action.startsWith("Guide")) {
                              void openExternalGuide(TESSERACT_GUIDE_URL);
                            } else if (action === "Revérifier") {
                              onRecheckCapabilities?.();
                            }
                            const next = (currentIdx + 1) % row.options.length;
                            setRowIndices((prev) => ({ ...prev, [key]: next }));
                            return;
                          }
                          if (row.title.includes("Whisper")) {
                            const action = row.options[currentIdx];
                            if (action.startsWith("Guide") || action === "Configurer") {
                              void openExternalGuide(WHISPER_GUIDE_URL);
                            } else if (action === "Revérifier") {
                              onRecheckCapabilities?.();
                            }
                            const next = (currentIdx + 1) % row.options.length;
                            setRowIndices((prev) => ({ ...prev, [key]: next }));
                            return;
                          }
                          const next = (currentIdx + 1) % row.options.length;
                          setRowIndices((prev) => ({ ...prev, [key]: next }));
                          onPersistSetting(`pref_${key}`, row.options[next]);
                          if (tab === "appearance" && idx === 0) {
                            setTheme(theme === "light" ? "dark" : "light");
                          }
                        }}
                        className={row.primary ? primaryButton : secondaryButton}
                      >
                        {label}
                      </button>
                    </div>
                  );
                })}
            </div>
          </div>
        </section>
      </motion.main>
    </motion.div>
  );
}

export default SettingsDialog;
