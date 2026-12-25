import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { Lightbulb, MessageSquareText } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type ReactNode,
} from "react";
import { SageShaderBg } from "./components/SageShaderBg";
import { MarkdownNoteView, StudioArtifactView } from "./components/StudioGraphics";
import { ConversationMap, type ConversationMapEntry } from "./components/conversation-map";
import { ConversationSearch, type SearchHit } from "./components/conversation-search";
import {
  EmptyState,
  EmptyStateGreeting,
  EmptyStateSuggestion,
  EmptyStateSuggestions,
} from "./components/empty-state";
import { ErrorState } from "./components/error-state";
import { PromptInputBox, type ReasoningEffort } from "./components/ui/ai-prompt-box";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
} from "./components/ui/chain-of-thought";
import { FeedbackBar } from "./components/ui/feedback-bar";
import { Loader } from "./components/ui/loader";
import { Source, SourceContent, SourceTrigger } from "./components/ui/source";
import { StreamingText } from "./components/streaming-text";
import { TextShimmer } from "./components/ui/text-shimmer";
import { Citation as InlineCitation } from "./components/inline-citation";
import SettingsDialog, {
  ModelSettingsPanel,
  Tag,
  isEmbeddingModel,
  primaryButton,
  secondaryButton,
  type LocalModelInfo,
  type SettingsTabKey,
} from "./SettingsDialog";
import "./App.css";

const TESSERACT_GUIDE_URL = "https://github.com/UB-Mannheim/tesseract/wiki";
const WHISPER_GUIDE_URL = "https://github.com/openai/whisper#setup";
const OLLAMA_GUIDE_URL = "https://ollama.com/download";

function readableAppError(err: unknown): string {
  const raw = (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/i, "");
  if (/command\s+\S+\s+not found/i.test(raw)) {
    return "Lectio n’a pas pu exécuter cette action. Relance l’application après l’avoir recompilée.";
  }
  return raw;
}

async function openExternalGuide(url: string) {
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

type View = "welcome" | "setup" | "library" | "workspace";
type Layout = "grid" | "list";
type LibraryDocument = {
  id: number;
  title: string;
  pageCount: number;
  icon?: string | null;
  folderId?: number | null;
};
type LibraryFolder = {
  id: number;
  workspaceId: number;
  parentId: number | null;
  name: string;
  createdAt: number;
};
type Workspace = { id: number; name: string; createdAt: number; updatedAt: number };
type FolderFilter = "all" | "root" | number;
type Citation = {
  chunkId: number;
  documentId?: number | null;
  pageNo: number;
  rank: number;
  score: number;
};
type Message = {
  id: number;
  sessionId: number;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  citations: Citation[];
  thought?: string;
};

function uniqueCitationPages(citations: Citation[]): Citation[] {
  const seen = new Set<string>();
  const unique: Citation[] = [];
  for (const citation of citations) {
    const key = `${citation.documentId ?? 0}:${citation.pageNo}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(citation);
  }
  return unique;
}
type ChatStreamEvent =
  | { type: "accepted"; payload: { userMessageId: number; assistantMessageId: number } }
  | { type: "delta"; payload: { text: string } }
  | { type: "thought"; payload: { text: string } }
  | { type: "citations"; payload: { items: Citation[] } }
  | { type: "completed"; payload: { text: string } }
  | { type: "error"; payload: { kind: string; message: string } }
  | { type: "done" };

type ChatStreamEnvelope = {
  sessionId: number;
  seq: number;
  event: ChatStreamEvent;
};

type StartRunDto = {
  sessionId: number;
  userMessageId: number;
  assistantMessageId: number;
};

type CitationContextValue = {
  citations: Citation[];
  onOpen: (pageNo: number, documentId?: number | null, chunkId?: number) => void;
};

const CitationContext = createContext<CitationContextValue | null>(null);

function CitationProvider({
  citations,
  onOpen,
  children,
}: CitationContextValue & { children: ReactNode }) {
  return (
    <CitationContext.Provider value={{ citations, onOpen }}>{children}</CitationContext.Provider>
  );
}

/** Rend les jetons `[citation:<chunk_id>]` du texte comme des puces cliquables vers la page source. */
function CitationAwareText({
  content,
  citations,
  onOpen,
  highlight,
}: {
  content: string;
  citations?: Citation[];
  onOpen?: (pageNo: number, documentId?: number | null, chunkId?: number) => void;
  highlight?: string;
}) {
  const context = useContext(CitationContext);
  const effectiveCitations = citations ?? context?.citations ?? [];
  const effectiveOnOpen = onOpen ?? context?.onOpen;
  const parts = content.split(/\[citation:(\d+)\]/g);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) {
          return (
            <span key={i}>
              <HighlightedText text={part} query={highlight} />
            </span>
          );
        }
        const chunkId = Number(part);
        const cit = effectiveCitations.find((c) => c.chunkId === chunkId);
        return cit ? (
          <InlineCitation
            key={i}
            index={cit.rank}
            source={{
              domain: "Source locale",
              title: `Page ${cit.pageNo}`,
              snippet: `Passage n°${cit.rank} - cliquez pour ouvrir l'aperçu de la page ${cit.pageNo}.`,
            }}
            onClick={() => effectiveOnOpen?.(cit.pageNo, cit.documentId, cit.chunkId)}
            className="mx-0.5 align-baseline"
          />
        ) : (
          <span key={i}>{`[citation:${part}]`}</span>
        );
      })}
    </>
  );
}

/** Pair optimiste [question, réponse] tenu hors des messages persistés pendant le stream. */
type LivePair = [Message, Message];

class LiveRunStore {
  pair: LivePair | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.pair;

  setPair(pair: LivePair | null) {
    this.pair = pair;
    for (const listener of this.listeners) listener();
  }

  updateAssistant(content: string) {
    if (!this.pair) return;
    this.setPair([this.pair[0], { ...this.pair[1], content }]);
  }

  appendAssistant(delta: string) {
    if (!this.pair) return;
    this.updateAssistant(this.pair[1].content + delta);
  }

  appendThought(delta: string) {
    if (!this.pair) return;
    const [user, assistant] = this.pair;
    this.setPair([
      user,
      { ...assistant, thought: `${assistant.thought ?? ""}${delta}` },
    ]);
  }
}

const liveRunStore = new LiveRunStore();

/** Messages persistés + couple en cours (le couple remplace ses équivalents persistés). */
function composedThread(persisted: Message[], pair: LivePair | null): Message[] {
  if (!pair) return persisted;
  const replaced = new Set(pair.map((m) => m.id));
  return [...persisted.filter((m) => !replaced.has(m.id)), ...pair];
}

function toMillis(ts: number): number {
  return ts > 0 && ts < 1_000_000_000_000 ? ts * 1000 : ts;
}

function formatRelativeTime(createdAt: number): string {
  const ms = toMillis(createdAt);
  const diffSeconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSeconds < 60) return "à l'instant";
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `il y a ${days} j`;
  return new Date(ms).toLocaleDateString("fr-FR");
}

function HighlightedText({
  text,
  query,
  markClassName = "rounded-sm bg-[#A67C52]/25 px-0.5 text-light-on-surface",
}: {
  text: string;
  query?: string;
  markClassName?: string;
}) {
  if (!query || !query.trim()) return <>{text}</>;
  const needle = query.toLowerCase();
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lower.indexOf(needle, cursor);
  let key = 0;
  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      parts.push(<span key={`t-${key++}`}>{text.slice(cursor, matchIndex)}</span>);
    }
    parts.push(
      <mark key={`m-${key++}`} className={markClassName}>
        {text.slice(matchIndex, matchIndex + needle.length)}
      </mark>
    );
    cursor = matchIndex + needle.length;
    matchIndex = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) {
    parts.push(<span key={`t-${key++}`}>{text.slice(cursor)}</span>);
  }
  return <>{parts}</>;
}

function MessageActions({ content, createdAt }: { content: string; createdAt: number }) {
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const date = createdAt > 0 ? new Date(toMillis(createdAt)) : null;
  return (
    <span className="flex items-center gap-gutter-sm text-light-on-surface-variant">
      <button
        type="button"
        aria-label="Copier le message"
        onClick={() => {
          void navigator.clipboard?.writeText(content)?.catch(() => undefined);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        }}
        className="inline-flex items-center justify-center w-7 h-7 rounded-sm border border-transparent hover:border-light-outline-variant/50 hover:bg-light-surface-container transition-colors"
      >
        <span className="material-symbols-outlined text-[16px]">
          {copied ? "check" : "content_copy"}
        </span>
      </button>
      {date && (
        <span className="font-label text-label-sm" title={date.toLocaleString("fr-FR")}>
          {formatRelativeTime(createdAt)}
        </span>
      )}
    </span>
  );
}

function ThoughtPulse() {
  return (
    <span className="thought-pulse" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} style={{ animationDelay: `${(i % 3) * 90 + Math.floor(i / 3) * 70}ms` }} />
      ))}
    </span>
  );
}

function ChatThought({ text, active }: { text: string; active: boolean }) {
  if (!active && !text.trim()) return null;
  return (
    <ChainOfThought className="w-full">
      <ChainOfThoughtStep defaultOpen={false}>
        <ChainOfThoughtTrigger
          leftIcon={active ? <ThoughtPulse /> : <Lightbulb className="size-4" />}
          swapIconOnHover={!active}
        >
          {active ? (
            <TextShimmer duration={1.6} spread={22} className="font-label text-[13px]">
              Réflexion
            </TextShimmer>
          ) : (
            "Réflexion"
          )}
        </ChainOfThoughtTrigger>
        <ChainOfThoughtContent>
          <ChainOfThoughtItem className="whitespace-pre-wrap font-body text-[13px] leading-5">
            {text.trim() || "Analyse de la question et des sources…"}
          </ChainOfThoughtItem>
        </ChainOfThoughtContent>
      </ChainOfThoughtStep>
    </ChainOfThought>
  );
}

function UserMessage({ msg, highlight }: { msg: Message; highlight?: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-xl px-gutter-md py-2.5 rounded-sm bg-light-primary text-light-on-primary shadow-[0_2px_6px_-3px_rgba(59,82,73,0.45)]">
        <p className="font-body text-body-md text-pretty whitespace-pre-wrap">
          <HighlightedText
            text={msg.content}
            query={highlight}
            markClassName="rounded-sm bg-white/25 px-0.5 text-light-on-primary"
          />
        </p>
      </div>
    </div>
  );
}

function AssistantMessage({
  msg,
  documentTitle,
  onOpen,
  highlight,
  thinking,
}: {
  msg: Message;
  documentTitle: string;
  onOpen: (pageNo: number, documentId?: number | null, chunkId?: number) => void;
  highlight?: string;
  thinking?: boolean;
}) {
  return (
    <CitationProvider citations={msg.citations} onOpen={onOpen}>
      <article aria-label="Réponse de Lectio" className="flex flex-col gap-gutter-md">
        <ChatThought text={msg.thought ?? ""} active={Boolean(thinking)} />
        {thinking && msg.content.trim() === "" ? null : thinking &&
          msg.content.trim().length > 0 &&
          !/\[citation:\d+\]/.test(msg.content) ? (
          <StreamingText
            segments={[{ text: msg.content }]}
            count={msg.content.split(" ").length}
            streaming={true}
            className="min-h-0 max-w-none font-body text-body-lg text-light-on-surface whitespace-pre-wrap"
          />
        ) : msg.content.trim() ? (
          <p className="font-body text-body-lg text-light-on-surface text-pretty whitespace-pre-wrap">
            <CitationAwareText content={msg.content} highlight={highlight} />
          </p>
        ) : null}
        {!thinking && msg.citations.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-label text-label-sm text-light-on-surface-variant">Sources :</span>
            {uniqueCitationPages(msg.citations).map((cit) => (
              <Source
                key={`${cit.documentId ?? 0}-${cit.pageNo}`}
                href={`lectio://document/${cit.documentId ?? 0}/page/${cit.pageNo}`}
                domain={documentTitle}
              >
                <SourceTrigger
                  label={`p. ${cit.pageNo}`}
                  showFavicon
                  onClick={() => onOpen(cit.pageNo, cit.documentId, cit.chunkId)}
                />
                <SourceContent
                  title={`${documentTitle} - page ${cit.pageNo}`}
                  description={`Passage n°${cit.rank} · source locale`}
                  onClick={() => onOpen(cit.pageNo, cit.documentId, cit.chunkId)}
                />
              </Source>
            ))}
          </div>
        )}
        <MessageActions content={msg.content} createdAt={msg.createdAt} />
      </article>
    </CitationProvider>
  );
}

function ChatViewport({
  messages,
  loading,
  livePair,
  documentTitle,
  onOpen,
  error,
  retrying,
  onRetry,
  searchQuery,
  activeSearchMessageId,
  mapEntries,
  footer,
}: {
  messages: Message[];
  loading: boolean;
  livePair: LivePair | null;
  documentTitle: string;
  onOpen: (pageNo: number, documentId?: number | null, chunkId?: number) => void;
  error: { title: string; detail: string } | null;
  retrying: boolean;
  onRetry: () => void;
  searchQuery?: string;
  activeSearchMessageId?: string;
  mapEntries: ConversationMapEntry[];
  footer?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [activeMapId, setActiveMapId] = useState<string | undefined>(undefined);

  const visibleMessages = useMemo(
    () =>
      messages.filter((msg) => {
        if (msg.role !== "assistant" || msg.content.trim() !== "") return true;
        return Boolean(loading && livePair && msg.id === livePair[1].id);
      }),
    [messages, loading, livePair]
  );
  const mapKey = mapEntries.map((entry) => entry.id).join("|");

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, loading, livePair]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const mapIdSet = new Set(mapEntries.map((entry) => entry.id));
    const items = Array.from(root.querySelectorAll<HTMLElement>("[data-message-id]")).filter((el) => {
      const id = el.getAttribute("data-message-id");
      return id !== null && mapIdSet.has(id);
    });
    if (items.length === 0) {
      setVisibleIds([]);
      setActiveMapId(undefined);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleIds((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const id = entry.target.getAttribute("data-message-id");
            if (!id) continue;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return Array.from(next);
        });
      },
      { root, threshold: 0.35 }
    );
    items.forEach((item) => observer.observe(item));

    const updateActive = () => {
      const rootTop = root.getBoundingClientRect().top;
      let current = items[0]?.getAttribute("data-message-id") ?? undefined;
      for (const item of items) {
        if (item.getBoundingClientRect().top <= rootTop + 96) {
          current = item.getAttribute("data-message-id") ?? current;
        }
      }
      setActiveMapId(current);
    };
    updateActive();
    root.addEventListener("scroll", updateActive, { passive: true });
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", updateActive);
    };
  }, [mapKey, visibleMessages.length]);

  const scrollToEntry = (id: string) => {
    setActiveMapId(id);
    document.getElementById(`chat-msg-${id}`)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  };

  return (
    <div className="relative flex-1 min-h-0 flex">
      <div
        id="messages-container"
        ref={containerRef}
        className="flex-1 min-w-0 px-gutter-xl py-gutter-lg flex flex-col gap-gutter-xl max-w-4xl w-full mx-auto overflow-y-auto workspace-scroll"
      >
        {visibleMessages.map((msg) => (
          <div key={msg.id} id={`chat-msg-${msg.id}`} data-message-id={String(msg.id)}>
            {msg.role === "user" ? (
              <UserMessage
                msg={msg}
                highlight={activeSearchMessageId === String(msg.id) ? searchQuery : undefined}
              />
            ) : (
              <AssistantMessage
                msg={msg}
                documentTitle={documentTitle}
                onOpen={onOpen}
                highlight={activeSearchMessageId === String(msg.id) ? searchQuery : undefined}
                thinking={Boolean(loading && livePair && msg.id === livePair[1].id)}
              />
            )}
          </div>
        ))}
        {loading && (!livePair || livePair[1].content.trim() === "") && !visibleMessages.some((msg) => msg.role === "assistant" && livePair && msg.id === livePair[1].id) && (
          <ChatThought text="" active />
        )}
        {error && (
          <ErrorState
            title={error.title}
            detail={error.detail}
            retrying={retrying}
            onRetry={onRetry}
          />
        )}
        {footer}
      </div>
      {mapEntries.length > 1 && (
        <div className="shrink-0 hidden md:flex items-stretch py-gutter-lg pr-gutter-sm">
          <ConversationMap
            entries={mapEntries}
            activeId={activeMapId}
            visibleIds={visibleIds}
            onSelect={scrollToEntry}
            side="left"
          />
        </div>
      )}
    </div>
  );
}

type Session = {
  id: number;
  documentId: number | null;
  title: string;
  createdAt: number;
  updatedAt: number;
};
type StudioFormat = {
  key: string;
  label: string;
  requiresModelTypes: string[];
  available: boolean;
  unavailableReason: string | null;
};

type ArtifactFile = {
  role: "primary" | "preview";
  mimeType: string;
  sizeBytes: number;
  filename: string;
};

type Artifact = {
  id: number;
  documentId: number | null;
  format: string;
  status: "pending" | "processing" | "ready" | "failed" | "cancelled";
  title: string;
  content: string;
  generation: number;
  metadata: string;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  files: ArtifactFile[];
};

function artifactIsRunning(status: Artifact["status"]) {
  return status === "pending" || status === "processing";
}

function artifactRowCaption(status: Artifact["status"]) {
  if (status === "failed") return "Échec";
  if (status === "cancelled") return "Annulé";
  return null;
}

const ARTIFACT_FORMAT_LABELS: Record<string, string> = {
  summary: "Markdown",
  flashcards: "Flashcards",
  quiz: "Quiz",
  podcast: "Podcast",
  docx: "Word",
  pdf: "PDF",
  xlsx: "Spreadsheet",
};

function artifactKindLabel(format: string) {
  return ARTIFACT_FORMAT_LABELS[format] ?? format;
}

type NoteItem = {
  id: number;
  documentId: number | null;
  kind: "note" | "quiz" | "report";
  title: string;
  content: string;
  createdAt: number;
};

const CHAT_SUGGESTIONS = [
  "Résume-moi ce chapitre en 5 points clés",
  "Quelles sont les définitions importantes ?",
  "Prépare un quiz sur cette source",
];

function LectioBrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="text-light-on-surface shrink-0"
    >
      <rect x="4.5" y="5.5" width="10.5" height="21" rx="2" stroke="currentColor" strokeWidth="1.9" />
      <rect x="17" y="5.5" width="10.5" height="21" rx="2" stroke="currentColor" strokeWidth="1.9" />
      <path d="M7.5 11H12M7.5 15H12M7.5 19H10.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M20 11H24.5M20 15H24.5M20 19H23" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function App() {
  const [view, setView] = useState<View>(() =>
    window.localStorage.getItem("lectio_welcome_seen") ? "library" : "welcome"
  );
  const [layout, setLayout] = useState<Layout>("grid");
  const [filter, setFilter] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importingPdf, setImportingPdf] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>("general");
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([
    { id: 1, name: "Bibliothèque par défaut", createdAt: 0, updatedAt: 0 },
  ]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(1);
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [folderFilter, setFolderFilter] = useState<FolderFilter>("all");
  const [activeDoc, setActiveDoc] = useState<LibraryDocument | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [chatModel, setChatModel] = useState<string>(
    () => window.localStorage.getItem("lectio_chat_model") || "qwen2.5:3b"
  );
  const [embedModel, setEmbedModel] = useState<string>(
    () => window.localStorage.getItem("lectio_embed_model") || "onnx:multilingual-e5-small"
  );
  const [username, setUsername] = useState<string>(
    () => window.localStorage.getItem("lectio_username") || ""
  );
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (window.localStorage.getItem("lectio_theme") === "dark" ? "dark" : "light")
  );
  const [capabilities, setCapabilities] = useState<{
    ocrAvailable: boolean;
    audioStudioAvailable: boolean;
    whisperAvailable: boolean;
    ollamaAvailable: boolean;
  }>({
    ocrAvailable: false,
    audioStudioAvailable: false,
    whisperAvailable: false,
    ollamaAvailable: false,
  });
  const [availableModels, setAvailableModels] = useState<string[]>([
    "qwen2.5:3b",
    "qwen2.5:7b",
    "gemma2:9b",
  ]);
  const [storageStats, setStorageStats] = useState<{
    dataDir: string;
    totalBytes: number;
    documentCount: number;
  } | null>(null);

  const openSettingsAt = (tab: SettingsTabKey = "general") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const persistSetting = (key: string, value: string) => {
    if (!isTauri()) return;
    void invoke("save_app_settings", { settings: { [key]: value } }).catch(() => undefined);
  };

  const updateChatModel = (model: string) => {
    setChatModel(model);
    window.localStorage.setItem("lectio_chat_model", model);
    persistSetting("chat_model", model);
    if (isTauri()) {
      void invoke("warmup_chat_model", { model }).catch(() => undefined);
    }
  };

  const updateEmbedModel = (model: string) => {
    setEmbedModel(model);
    window.localStorage.setItem("lectio_embed_model", model);
    persistSetting("embed_model", model);
  };

  const updateUsername = (name: string) => {
    setUsername(name);
    window.localStorage.setItem("lectio_username", name);
    persistSetting("username", name);
  };

  const updateTheme = (next: "light" | "dark") => {
    setTheme(next);
    window.localStorage.setItem("lectio_theme", next);
    persistSetting("theme", next);
  };

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const refreshDocuments = () => {
    if (!isTauri()) return;
    void invoke<LibraryDocument[]>("list_library_documents")
      .then(setDocuments)
      .catch((err) => setStatusError(String(err)));
  };

  const refreshFolders = () => {
    if (!isTauri()) return;
    void invoke<LibraryFolder[]>("list_folders", { workspaceId: activeWorkspaceId })
      .then(setFolders)
      .catch((err) => setStatusError(String(err)));
  };

  useEffect(() => {
    refreshDocuments();
    if (!isTauri()) return;
    // Gate d'onboarding persisté côté backend : tant que la configuration
    // n'est pas terminée, on repart de l'écran d'accueil.
    void invoke<{ completed: boolean }>("get_onboarding_status")
      .then((status) => {
        if (!status.completed) setView("welcome");
      })
      .catch(() => undefined);
    void invoke<{
      ocrAvailable: boolean;
      audioStudioAvailable: boolean;
      whisperAvailable: boolean;
      ollamaAvailable: boolean;
    }>("check_capabilities")
      .then(setCapabilities)
      .catch(() => undefined);
    void invoke<LocalModelInfo[]>("list_local_models")
      .then((models) => {
        const chatModels = models.filter((model) => !isEmbeddingModel(model)).map((model) => model.name);
        if (chatModels.length > 0) {
          setAvailableModels(chatModels);
          setChatModel((prev) => (chatModels.includes(prev) ? prev : chatModels[0]));
        }
      })
      .catch(() => undefined);
    void invoke<{ dataDir: string; totalBytes: number; documentCount: number }>("get_storage_stats")
      .then(setStorageStats)
      .catch(() => undefined);
    void invoke<Record<string, string>>("get_app_settings")
      .then((saved) => {
        if (saved.chat_model) setChatModel(saved.chat_model);
        if (saved.embed_model) {
          setEmbedModel(saved.embed_model);
          window.localStorage.setItem("lectio_embed_model", saved.embed_model);
        }
        if (saved.username) setUsername(saved.username);
        if (saved.theme === "dark" || saved.theme === "light") setTheme(saved.theme);
      })
      .catch(() => undefined);
    void invoke<Workspace[]>("list_workspaces")
      .then((list) => {
        if (list.length === 0) return;
        setWorkspaces(list);
        setActiveWorkspaceId((prev) => (list.some((w) => w.id === prev) ? prev : list[0].id));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshFolders();
  }, [activeWorkspaceId]);

  const handleCreateWorkspace = async (name: string) => {
    if (!isTauri()) return;
    try {
      const created = await invoke<Workspace>("create_workspace", { name });
      setWorkspaces((prev) => [...prev, created]);
      setActiveWorkspaceId(created.id);
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleSetDocumentIcon = async (id: number, icon: string) => {
    if (!isTauri()) return;
    try {
      await invoke("set_document_icon", { documentId: id, icon });
      refreshDocuments();
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleReindexDocument = async (id: number) => {
    if (!isTauri()) return;
    try {
      setStatusError(null);
      await invoke<number>("reindex_document_vectors", { documentId: id });
    } catch (err) {
      setStatusError(`Réindexation vectorielle impossible : ${String(err)}`);
    }
  };

  const handleRenameDocument = async (id: number, title: string) => {
    if (!isTauri()) return;
    try {
      await invoke("rename_document", { documentId: id, title });
      refreshDocuments();
      if (activeDoc?.id === id) setActiveDoc({ ...activeDoc, title });
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleDeleteDocument = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke("delete_document", { documentId: id });
      refreshDocuments();
      if (activeDoc?.id === id) setActiveDoc(null);
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleImportPdf = async () => {
    if (!isTauri()) {
      setView("workspace");
      return;
    }
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Documents PDF", extensions: ["pdf"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setStatusError(null);
      setImportingPdf(true);
      const doc = await invoke<LibraryDocument>("import_pdf", {
        path: selected,
        workspaceId: activeWorkspaceId,
        folderId: typeof folderFilter === "number" ? folderFilter : null,
      });
      refreshDocuments();
      setActiveDoc(doc);
      setView("workspace");
    } catch (err) {
      const message = String(err);
      setStatusError(message.toLowerCase().includes("annul") ? "Import annulé." : message);
    } finally {
      setImportingPdf(false);
    }
  };

  const handleCancelImport = () => {
    if (!isTauri()) return;
    void invoke("cancel_import").catch(() => undefined);
  };

  const handleCreateFolder = async (parentId: number | null = null) => {
    if (!isTauri()) return;
    const name = window.prompt(parentId === null ? "Nom du dossier" : "Nom du sous-dossier");
    if (!name?.trim()) return;
    try {
      const folder = await invoke<LibraryFolder>("create_folder", {
        workspaceId: activeWorkspaceId,
        name: name.trim(),
        parentId,
      });
      refreshFolders();
      setFolderFilter(folder.id);
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleSetFolderParent = async (folderId: number, parentId: number | null) => {
    if (!isTauri()) return;
    try {
      await invoke("set_folder_parent", { folderId, parentId });
      refreshFolders();
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleRenameFolder = async (id: number, name: string) => {
    if (!isTauri()) return;
    try {
      await invoke("rename_folder", { folderId: id, name });
      refreshFolders();
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleDeleteFolder = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke("delete_folder", { folderId: id });
      refreshFolders();
      refreshDocuments();
      if (folderFilter === id) setFolderFilter("all");
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const handleMoveDocument = async (documentId: number, folderId: number | null) => {
    if (!isTauri()) return;
    try {
      await invoke("set_document_folder", { documentId, folderId });
      refreshDocuments();
    } catch (err) {
      setStatusError(String(err));
    }
  };

  return (
    <>
      {importingPdf && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-light-on-surface/20 backdrop-blur-xs"
        >
          <div className="px-6 py-4 rounded-2xl setup-panel flex items-center gap-3.5">
            <Loader variant="classic" size="md" className="shrink-0" />
            <div className="flex flex-col gap-2">
              <span className="font-label text-label-lg font-semibold text-light-on-surface">
                Importation du PDF en cours…
              </span>
              <span className="font-body text-label-sm text-light-on-surface-variant">
                Extraction du texte et indexation locale
              </span>
              <button
                type="button"
                onClick={handleCancelImport}
                className="self-start mt-1 font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface underline-offset-2 hover:underline"
              >
                Annuler
              </button>
            </div>
          </div>
        </div>
      )}

      {statusError && (
        <div
          role="alert"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-light-error-container text-light-on-error-container text-body-md shadow-md flex items-center gap-2"
        >
          <span>{readableAppError(statusError)}</span>
          <button type="button" onClick={() => setStatusError(null)} className="font-bold">×</button>
        </div>
      )}

      {view === "welcome" && (
        <WelcomeScreen onNext={() => setView("setup")} />
      )}

      {view === "setup" && (
        <InitialSetupScreen
          capabilities={capabilities}
          initialTheme={theme}
          onThemePreview={updateTheme}
          onRecheckCapabilities={() => {
            if (!isTauri()) return;
            void invoke<{
              ocrAvailable: boolean;
              audioStudioAvailable: boolean;
              whisperAvailable: boolean;
              ollamaAvailable: boolean;
            }>("check_capabilities")
              .then(setCapabilities)
              .catch(() => undefined);
          }}
          onFinish={(cfg) => {
            window.localStorage.setItem("lectio_welcome_seen", "1");
            updateUsername(cfg.username);
            updateTheme(cfg.theme);
            updateChatModel(cfg.chatModel);
            updateEmbedModel(cfg.embedModel || "onnx:multilingual-e5-small");
            persistSetting("models_dir", cfg.modelsDir);
            if (isTauri()) {
              void invoke("set_library_dir", { path: cfg.libraryDir })
                .then(() =>
                  invoke("complete_onboarding", {
                    embeddingModel: cfg.embedModel || "onnx:multilingual-e5-small",
                  })
                )
                .catch(() => undefined);
            }
            setView("library");
            if (documents.length === 0) {
              void handleImportPdf();
            }
          }}
        />
      )}

      {view === "library" && (
        <NotebooksScreen
          documents={documents}
          folders={folders}
          folderFilter={folderFilter}
          setFolderFilter={setFolderFilter}
          filter={filter}
          layout={layout}
          setFilter={setFilter}
          setLayout={setLayout}
          openSettings={() => openSettingsAt("general")}
          onNewNotebook={() => void handleImportPdf()}
          onCreateFolder={(parentId) => void handleCreateFolder(parentId)}
          onRenameFolder={(id, name) => void handleRenameFolder(id, name)}
          onDeleteFolder={(id) => void handleDeleteFolder(id)}
          onMoveDoc={(id, folderId) => void handleMoveDocument(id, folderId)}
          onMoveFolder={(id, parentId) => void handleSetFolderParent(id, parentId)}
          onRenameDoc={(id, title) => void handleRenameDocument(id, title)}
          onSetDocIcon={(id, icon) => void handleSetDocumentIcon(id, icon)}
          onReindexDoc={(id) => void handleReindexDocument(id)}
          onDeleteDoc={(id) => void handleDeleteDocument(id)}
          ollamaAvailable={capabilities.ollamaAvailable}
          onInstallOllama={() => void openExternalGuide(OLLAMA_GUIDE_URL)}
          onRecheckOllama={() => {
            if (!isTauri()) return;
            void invoke<{
              ocrAvailable: boolean;
              audioStudioAvailable: boolean;
              whisperAvailable: boolean;
              ollamaAvailable: boolean;
            }>("check_capabilities")
              .then(setCapabilities)
              .catch(() => undefined);
          }}
          openDocument={(doc) => {
            setActiveDoc(doc);
            setView("workspace");
          }}
        />
      )}

      {view === "workspace" && (
        <WorkspaceScreen
          activeDoc={activeDoc}
          documents={documents}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onWorkspaceChange={setActiveWorkspaceId}
          onCreateWorkspace={(name) => void handleCreateWorkspace(name)}
          chatModel={chatModel}
          availableModels={availableModels}
          onModelChange={updateChatModel}
          audioStudioAvailable={capabilities.audioStudioAvailable}
          whisperAvailable={capabilities.whisperAvailable}
          onImportPdf={() => void handleImportPdf()}
          goHome={() => {
            refreshDocuments();
            setView("library");
          }}
          openSettings={(tab) => openSettingsAt(tab ?? "general")}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          initialTab={settingsTab}
          chatModel={chatModel}
          setChatModel={updateChatModel}
          embedModel={embedModel}
          setEmbedModel={updateEmbedModel}
          username={username}
          setUsername={updateUsername}
          theme={theme}
          setTheme={updateTheme}
          capabilities={capabilities}
          onRecheckCapabilities={() => {
            if (!isTauri()) return;
            void invoke<{
              ocrAvailable: boolean;
              audioStudioAvailable: boolean;
              whisperAvailable: boolean;
              ollamaAvailable: boolean;
            }>("check_capabilities")
              .then(setCapabilities)
              .catch(() => undefined);
          }}
          storageStats={storageStats}
          onPersistSetting={persistSetting}
          onLocalModelsDetected={(models) => {
            const chatModels = models
              .filter((model) => !isEmbeddingModel(model))
              .map((model) => model.name);
            if (chatModels.length > 0) setAvailableModels(chatModels);
          }}
          close={() => setSettingsOpen(false)}
        />
      )}
    </>
  );
}

/* ============================================================================
   ÉCRAN 1 : Accueil - Fond Sauge & Papier (1_accueil.raw.html)
============================================================================ */
function WelcomeScreen({ onNext }: { onNext: () => void }) {
  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col justify-between shader-fallback-sage">
      <SageShaderBg animated />
      <div
        aria-hidden="true"
        className="paper-wash pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(55% 48% at 50% 48%, rgba(246, 247, 244, 0.78) 0%, rgba(246, 247, 244, 0.28) 60%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <header className="relative z-10 w-full flex items-center justify-center pt-gutter-xl px-page-margin">
        <div className="flex items-center gap-gutter-sm">
          <LectioBrandMark size={28} />
          <span className="font-headline text-headline-md text-light-on-surface tracking-tight">Lectio</span>
        </div>
      </header>

      <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-page-margin pb-section">
        <div className="w-full max-w-2xl mx-auto flex flex-col items-center text-center gap-gutter-lg">
          <h1 className="font-display text-display-lg text-light-on-surface text-balance">
            Vos cours en PDF, interrogés en local avec sources citées
          </h1>
          <p className="font-body text-body-lg text-light-on-surface-variant text-pretty max-w-xl">
            Importez vos supports de cours, posez vos questions en langage naturel et vérifiez chaque
            réponse grâce à l’aperçu visuel de la page citée.
          </p>
          <div className="pt-gutter-sm">
            <button
              type="button"
              onClick={onNext}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary active:scale-95 transition-colors duration-state-change ease-state-change"
            >
              <span className="font-label text-label-lg">Importer mes premiers cours</span>
              <span className="material-symbols-outlined text-body-lg" aria-hidden="true">chevron_right</span>
            </button>
          </div>
        </div>
      </main>

      <footer className="relative z-10 h-12" aria-hidden="true" />
    </div>
  );
}

/* ============================================================================
   ÉCRAN 2 : Configuration initiale (assistant en pages, style Paramètres)
============================================================================ */
type SetupResult = {
  username: string;
  theme: "light" | "dark";
  libraryDir: string;
  modelsDir: string;
  chatModel: string;
  embedModel: string;
};

function InitialSetupScreen({
  onFinish,
  capabilities,
  initialTheme,
  onThemePreview,
  onRecheckCapabilities,
}: {
  onFinish: (cfg: SetupResult) => void;
  capabilities: {
    ocrAvailable: boolean;
    audioStudioAvailable: boolean;
    whisperAvailable?: boolean;
    ollamaAvailable?: boolean;
  };
  initialTheme: "light" | "dark";
  onThemePreview: (next: "light" | "dark") => void;
  onRecheckCapabilities: () => void;
}) {
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [username, setUsername] = useState(() => window.localStorage.getItem("lectio_username") || "");
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [libraryDir, setLibraryDir] = useState("~/Documents/Lectio/Cours");
  const [modelsDir, setModelsDir] = useState("~/Documents/Lectio/Modeles");
  const [chatModel, setChatModel] = useState("qwen2.5:3b");
  const [embedModel, setEmbedModel] = useState("onnx:multilingual-e5-small");
  const [localModels, setLocalModels] = useState<LocalModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [pullPercent, setPullPercent] = useState(0);
  const [pullStatus, setPullStatus] = useState("");
  const [pullError, setPullError] = useState<string | null>(null);

  const steps = [
    { id: 0 as const, label: "Profil & thème", icon: "person" },
    { id: 1 as const, label: "Stockage", icon: "folder" },
    { id: 2 as const, label: "Modèles locaux", icon: "memory" },
    { id: 3 as const, label: "Modules & mises à jour", icon: "tune" },
  ];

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
      const chatInstalled = models.filter((m) => !isEmbeddingModel(m)).map((m) => m.name);
      const embedInstalled = models.filter((m) => isEmbeddingModel(m)).map((m) => m.name);
      if (chatInstalled.length > 0 && !chatInstalled.includes(chatModel)) {
        setChatModel(chatInstalled[0]);
      }
      if (embedInstalled.length > 0 && !embedInstalled.includes(embedModel)) {
        setEmbedModel(embedInstalled[0]);
      }
    } catch (err) {
      setLocalModels([]);
      setModelsError(String(err));
    } finally {
      setModelsLoading(false);
    }
  };

  useEffect(() => {
    void refreshLocalModels();
    if (!isTauri()) return;
    const unlisten = listen<{ percent: number; status: string }>("pull-progress", (event) => {
      setPullPercent(event.payload.percent);
      setPullStatus(event.payload.status);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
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

  const pickDirectory = async (setter: (val: string) => void) => {
    if (!isTauri()) return;
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string" && picked.trim()) {
      setter(picked);
    }
  };

  const handleComplete = () => {
    onFinish({
      username: username.trim(),
      theme,
      libraryDir,
      modelsDir,
      chatModel,
      embedModel,
    });
  };

  const stepTitles = [
    "Bienvenue sur Lectio",
    "Stockage local",
    "Modèles locaux",
    "Modules & mises à jour",
  ];
  const stepDescriptions = [
    "Personnalisez votre espace de travail local avant de choisir vos modèles.",
    "Choisissez où Lectio range vos cours et les fichiers de modèles. Tout reste sur cet appareil.",
    "Détectez les modèles déjà présents dans Ollama, téléchargez-en depuis le catalogue, puis choisissez vos modèles de chat et d’embedding.",
    "Faites le point sur les outils optionnels détectés sur cet appareil. Modifiable plus tard dans Paramètres.",
  ];

  return (
    <div className="relative h-screen w-full overflow-hidden flex items-center justify-center p-gutter-lg shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="paper-wash pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(60% 54% at 50% 50%, rgba(246, 247, 244, 0.72) 0%, rgba(246, 247, 244, 0.28) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <section
        aria-labelledby="setup-heading"
        className="relative z-10 w-full max-w-[1040px] h-[min(86vh,760px)] bg-light-surface-container-lowest rounded-sm overflow-hidden flex setup-panel"
      >
        <aside className="w-56 shrink-0 soft-divider-r bg-light-surface-container-lowest px-3 py-7 nav-scroll overflow-y-auto">
          <div className="px-2 mb-6 flex items-center gap-2">
            <LectioBrandMark size={22} />
            <span className="font-headline text-[16px] leading-6 font-semibold text-light-on-surface tracking-tight">
              Lectio
            </span>
          </div>
          <p className="px-2 mb-2 font-body text-[12px] leading-4 text-light-on-surface-variant">
            Configuration
          </p>
          <nav aria-label="Étapes de configuration" className="flex flex-col">
            {steps.map((s) => {
              const selected = step === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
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
                    {s.icon}
                  </span>
                  <span>{s.label}</span>
                </button>
              );
            })}
          </nav>
          <p className="px-2 mt-8 font-body text-[12px] leading-4 text-light-on-surface-variant">
            Tout reste local sur cet appareil.
          </p>
        </aside>

        <section className="flex-1 min-w-0 bg-light-surface-container-lowest relative flex flex-col">
          <div className="flex-1 overflow-y-auto px-10 py-10 nav-scroll">
            <div className="max-w-2xl flex flex-col gap-8">
              <header className="flex flex-col gap-2">
                <h1 id="setup-heading" className="font-body text-[20px] leading-7 font-semibold text-light-on-surface">
                  {stepTitles[step]}
                </h1>
                <p className="font-body text-[13px] leading-5 text-light-on-surface-variant max-w-xl">
                  {stepDescriptions[step]}
                </p>
              </header>

              {/* Étape 1 : Profil & Apparence */}
              {step === 0 && (
                <div key="step-0" className="step-enter flex flex-col">
                  <div className="py-5 soft-divider-b flex flex-col gap-2">
                    <label htmlFor="setup-username" className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                      Votre nom ou pseudonyme
                    </label>
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Utilisé uniquement localement dans votre espace de révision.
                    </p>
                    <input
                      id="setup-username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Ex. Euloge"
                      className="mt-1 w-full max-w-sm px-3 py-2 rounded-sm bg-light-surface-container-lowest soft-field font-body text-[14px] leading-5 text-light-on-surface focus:border-light-primary focus:outline-none"
                    />
                  </div>

                  <div className="py-5 soft-divider-b flex flex-col gap-3">
                    <div>
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Thème de l’interface
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Modifiable à tout moment depuis les paramètres.
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <button
                        type="button"
                        onClick={() => {
                          setTheme("light");
                          onThemePreview("light");
                        }}
                        className={`px-3.5 py-3 rounded-sm border text-left flex items-center justify-between gap-3 transition-colors ${
                          theme === "light"
                            ? "border-light-primary bg-light-surface-container shadow-[0_1px_2px_rgba(59,82,73,0.05)]"
                            : "border-light-outline-variant/55 bg-light-surface-container-lowest shadow-[0_1px_2px_rgba(59,82,73,0.04)] hover:bg-light-surface-container"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="h-7 w-7 rounded-sm bg-[#F6F7F4] border border-light-outline-variant/50 flex items-center justify-center shrink-0" aria-hidden="true">
                            <span className="h-3 w-3 rounded-sm bg-[#C5D5CC]" />
                          </span>
                          <div>
                            <div className="font-body text-[14px] leading-5 font-medium text-light-on-surface">Clair</div>
                            <div className="font-body text-[12px] leading-4 text-light-on-surface-variant">Sauge et papier</div>
                          </div>
                        </div>
                        {theme === "light" && (
                          <span className="material-symbols-outlined text-[16px] text-light-primary" aria-hidden="true">check</span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setTheme("dark");
                          onThemePreview("dark");
                        }}
                        className={`px-3.5 py-3 rounded-sm border text-left flex items-center justify-between gap-3 transition-colors ${
                          theme === "dark"
                            ? "border-light-primary bg-light-surface-container shadow-[0_1px_2px_rgba(59,82,73,0.05)]"
                            : "border-light-outline-variant/55 bg-light-surface-container-lowest shadow-[0_1px_2px_rgba(59,82,73,0.04)] hover:bg-light-surface-container"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="h-7 w-7 rounded-sm bg-[#141716] border border-white/15 flex items-center justify-center shrink-0" aria-hidden="true">
                            <span className="h-3 w-3 rounded-sm bg-[#8FB8A4]" />
                          </span>
                          <div>
                            <div className="font-body text-[14px] leading-5 font-medium text-light-on-surface">Sombre</div>
                            <div className="font-body text-[12px] leading-4 text-light-on-surface-variant">Sauge minéral</div>
                          </div>
                        </div>
                        {theme === "dark" && (
                          <span className="material-symbols-outlined text-[16px] text-light-primary" aria-hidden="true">check</span>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Étape 2 : Stockage */}
              {step === 1 && (
                <div key="step-1" className="step-enter flex flex-col">
                  <div className="py-5 soft-divider-b flex flex-col gap-2">
                    <span className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                      Bibliothèque des cours PDF
                    </span>
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Emplacement local où sont copiés et gérés les PDF importés.
                    </p>
                    <div className="mt-1 flex items-center gap-3">
                      <div className="flex-1 min-w-0 px-3 py-2 rounded-sm soft-field bg-light-surface-container-lowest font-mono text-[12px] leading-5 text-light-on-surface truncate">
                        {libraryDir}
                      </div>
                      <button
                        type="button"
                        onClick={() => void pickDirectory(setLibraryDir)}
                        className={secondaryButton}
                      >
                        Changer
                      </button>
                    </div>
                  </div>

                  <div className="py-5 soft-divider-b flex flex-col gap-2">
                    <span className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                      Dossier des modèles IA
                    </span>
                    <p className="font-body text-[13px] leading-5 text-light-on-surface-variant">
                      Dossier local de référence pour vos modèles (Ollama conserve ses propres fichiers).
                    </p>
                    <div className="mt-1 flex items-center gap-3">
                      <div className="flex-1 min-w-0 px-3 py-2 rounded-sm soft-field bg-light-surface-container-lowest font-mono text-[12px] leading-5 text-light-on-surface truncate">
                        {modelsDir}
                      </div>
                      <button
                        type="button"
                        onClick={() => void pickDirectory(setModelsDir)}
                        className={secondaryButton}
                      >
                        Changer
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Étape 3 : Modèles locaux */}
              {step === 2 && (
                <div key="step-2" className="step-enter flex flex-col gap-8">
                  <section className="flex flex-col">
                    <div className="pb-3">
                      <h2 className="font-headline text-[18px] leading-7 font-semibold text-light-on-surface">
                        Modèle de chat
                      </h2>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Détecté dans Ollama s’il est déjà installé, ou téléchargeable depuis le catalogue ci-dessous.
                      </p>
                    </div>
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
                  </section>

                  <section className="flex flex-col soft-divider-t pt-8">
                    <div className="pb-3">
                      <h2 className="font-headline text-[18px] leading-7 font-semibold text-light-on-surface">
                        Modèle d’embedding
                      </h2>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Sert à indexer vos PDF et à la recherche sémantique. Changer de modèle demandera une réindexation.
                      </p>
                    </div>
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
                      showEngineStatus={false}
                    />
                  </section>

                  <section className="flex flex-col soft-divider-t pt-8">
                    <div className="pb-3">
                      <h2 className="font-headline text-[18px] leading-7 font-semibold text-light-on-surface">
                        Modèle de la voix
                      </h2>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        Transcription et synthèse vocales pour le Studio Audio / Podcast.
                      </p>
                    </div>
                    <div className="py-5 soft-divider-b flex items-start justify-between gap-8">
                      <div className="min-w-0">
                        <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                          Whisper + FFmpeg
                        </p>
                        <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                          {capabilities.audioStudioAvailable
                            ? "Outils détectés sur cet appareil. Le choix d’un modèle vocal dédié sera configurable dans une prochaine version."
                            : "Aucun modèle vocal configuré : la synthèse et la transcription vocales ne sont pas encore prises en charge. Installez Whisper + FFmpeg pour préparer le Studio Audio."}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Tag>{capabilities.audioStudioAvailable ? "Détecté" : "Indisponible"}</Tag>
                          <Tag>Voix</Tag>
                        </div>
                      </div>
                      <span className="shrink-0 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        {capabilities.audioStudioAvailable ? "Prêt" : "Indisponible"}
                      </span>
                    </div>
                  </section>
                </div>
              )}

              {/* Étape 4 : Modules & mises à jour */}
              {step === 3 && (
                <div key="step-3" className="step-enter flex flex-col">
                  <div className="py-5 soft-divider-b flex items-start justify-between gap-8">
                    <div className="min-w-0">
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Ollama (chat)
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        {capabilities.ollamaAvailable
                          ? "Ollama répond sur localhost:11434. Vous pouvez poser des questions sur vos PDF."
                          : "Ollama n’est pas détecté. Sans lui, Lectio importe et cherche (embedder embarqué), mais ne rédige pas de réponses. Installez Ollama, démarrez-le, puis revérifiez. Lectio ne télécharge pas Ollama lui-même."}
                      </p>
                      {!capabilities.ollamaAvailable && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={secondaryButton}
                            onClick={() => void openExternalGuide(OLLAMA_GUIDE_URL)}
                          >
                            Télécharger Ollama
                          </button>
                          <button type="button" className={secondaryButton} onClick={onRecheckCapabilities}>
                            Revérifier
                          </button>
                        </div>
                      )}
                    </div>
                    <Tag>{capabilities.ollamaAvailable ? "Détecté" : "Indisponible"}</Tag>
                  </div>

                  <div className="py-5 soft-divider-b flex items-start justify-between gap-8">
                    <div className="min-w-0">
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        OCR pour PDF scannés (Tesseract)
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        {capabilities.ocrAvailable
                          ? "Tesseract est détecté dans le PATH : l’OCR des pages scannées est disponible."
                          : "Tesseract n’est pas dans le PATH. Installez-le, cochez « Add to PATH », puis revérifiez. Sans cela, les PDF scannés restent non recherchables."}
                      </p>
                      {!capabilities.ocrAvailable && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={secondaryButton}
                            onClick={() => void openExternalGuide(TESSERACT_GUIDE_URL)}
                          >
                            Guide d’installation
                          </button>
                          <button type="button" className={secondaryButton} onClick={onRecheckCapabilities}>
                            Revérifier
                          </button>
                        </div>
                      )}
                    </div>
                    <Tag>{capabilities.ocrAvailable ? "Détecté" : "Indisponible"}</Tag>
                  </div>

                  <div className="py-5 soft-divider-b flex items-start justify-between gap-8">
                    <div className="min-w-0">
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Studio Audio / Vidéo (Whisper + FFmpeg)
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        {capabilities.audioStudioAvailable
                          ? "Whisper et FFmpeg sont détectés : le Studio Audio est disponible."
                          : "Optionnel. Whisper sert à la dictée, FFmpeg à l’audio. Sans eux, le chat PDF, les fiches et les quiz restent utilisables."}
                      </p>
                      {!capabilities.audioStudioAvailable && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={secondaryButton}
                            onClick={() => void openExternalGuide(WHISPER_GUIDE_URL)}
                          >
                            Guide d’installation
                          </button>
                          <button type="button" className={secondaryButton} onClick={onRecheckCapabilities}>
                            Revérifier
                          </button>
                        </div>
                      )}
                    </div>
                    <Tag>{capabilities.audioStudioAvailable ? "Détecté" : "Indisponible"}</Tag>
                  </div>

                  <div className="py-5 soft-divider-b flex items-start justify-between gap-8">
                    <div className="min-w-0">
                      <p className="font-body text-[14px] leading-5 font-medium text-light-on-surface">
                        Mises à jour
                      </p>
                      <p className="mt-1 font-body text-[13px] leading-5 text-light-on-surface-variant">
                        La vérification se fait manuellement dans Paramètres → À propos ; aucune requête n’est envoyée automatiquement.
                      </p>
                    </div>
                    <Tag>Manuel</Tag>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="soft-divider-t px-10 py-4 flex items-center justify-between gap-4 shrink-0">
            <span className="font-body text-[13px] leading-5 text-light-on-surface-variant">
              Étape {step + 1} sur {steps.length} · Tout reste local.
            </span>
            <div className="flex items-center gap-2">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2 | 3)}
                  className={secondaryButton}
                >
                  Précédent
                </button>
              )}
              {step < 3 ? (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2 | 3)}
                  className={primaryButton}
                >
                  Suivant
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">chevron_right</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleComplete}
                  className={primaryButton}
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">check</span>
                  Terminer la configuration
                </button>
              )}
            </div>
          </div>
        </section>
      </section>
    </div>
  );
}

/* ============================================================================
   ÉCRAN 3 : Mes notebooks - Lectio (3_notebooks.raw.html)
============================================================================ */
type NotebookSort = "recent" | "alpha-asc" | "alpha-desc" | "pages";

const EMOJI_PRESETS = ["📚", "🧠", "⚖️", "💻", "🔬", "📊", "🌐", "📝", "🎓", "📖"];

function NotebooksScreen({
  documents,
  folders,
  folderFilter,
  setFolderFilter,
  filter,
  layout,
  setFilter,
  setLayout,
  openSettings,
  onNewNotebook,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveDoc,
  onMoveFolder,
  ollamaAvailable = true,
  onInstallOllama,
  onRecheckOllama,
  onRenameDoc,
  onSetDocIcon,
  onReindexDoc,
  onDeleteDoc,
  openDocument,
}: {
  documents: LibraryDocument[];
  folders: LibraryFolder[];
  folderFilter: FolderFilter;
  setFolderFilter: (value: FolderFilter) => void;
  filter: string;
  layout: Layout;
  setFilter: (value: string) => void;
  setLayout: (value: Layout) => void;
  openSettings: () => void;
  onNewNotebook: () => void;
  onCreateFolder: (parentId?: number | null) => void;
  onRenameFolder: (id: number, name: string) => void;
  onDeleteFolder: (id: number) => void;
  onMoveDoc: (id: number, folderId: number | null) => void;
  onMoveFolder: (id: number, parentId: number | null) => void;
  ollamaAvailable?: boolean;
  onInstallOllama?: () => void;
  onRecheckOllama?: () => void;
  onRenameDoc: (id: number, title: string) => void;
  onSetDocIcon: (id: number, icon: string) => void;
  onReindexDoc: (id: number) => void;
  onDeleteDoc: (id: number) => void;
  openDocument: (doc: LibraryDocument | null) => void;
}) {
  const [sortBy, setSortBy] = useState<NotebookSort>("recent");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [cardMenuKey, setCardMenuKey] = useState<string | null>(null);
  const [moveMenuKey, setMoveMenuKey] = useState<string | null>(null);
  const [folderMenuId, setFolderMenuId] = useState<number | null>(null);
  const [demoOverrides, setDemoOverrides] = useState<Record<string, { title?: string; deleted?: boolean }>>({});
  const [iconOverrides, setIconOverrides] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem("lectio_notebook_icons") || "{}");
    } catch {
      return {};
    }
  });
  const [renameTarget, setRenameTarget] = useState<{ key: string; docId: number | null; title: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [iconTarget, setIconTarget] = useState<{ key: string; docId: number | null; title: string } | null>(null);
  const [customEmoji, setCustomEmoji] = useState("");

  const saveIcon = (key: string, docId: number | null, iconValue: string) => {
    if (docId !== null) {
      onSetDocIcon(docId, iconValue);
    }
    const next = { ...iconOverrides, [key]: iconValue };
    setIconOverrides(next);
    window.localStorage.setItem("lectio_notebook_icons", JSON.stringify(next));
    setIconTarget(null);
    setCustomEmoji("");
  };

  const cards = useMemo(() => {
    const base = documents
      .map((doc) => {
        const override = demoOverrides[String(doc.id)];
        if (override?.deleted) return null;
        return {
          key: String(doc.id),
          docId: doc.id as number | null,
          title: override?.title ?? doc.title,
          meta: `${doc.pageCount} pages · document local`,
          pageCount: doc.pageCount,
          icon: iconOverrides[String(doc.id)] || doc.icon || "picture_as_pdf",
          doc,
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);

    const inFolder = base.filter((c) => {
      if (folderFilter === "all") return true;
      if (folderFilter === "root") return c.doc.folderId == null;
      return c.doc.folderId === folderFilter;
    });
    const filtered = inFolder.filter((c) => c.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
    if (sortBy === "alpha-asc") {
      return [...filtered].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === "alpha-desc") {
      return [...filtered].sort((a, b) => b.title.localeCompare(a.title));
    }
    if (sortBy === "pages") {
      return [...filtered].sort((a, b) => b.pageCount - a.pageCount);
    }
    return filtered;
  }, [documents, filter, folderFilter, sortBy, demoOverrides, iconOverrides]);

  const folderTree = useMemo(() => {
    const byParent = new Map<number | "root", LibraryFolder[]>();
    for (const folder of folders) {
      const key = folder.parentId ?? "root";
      const list = byParent.get(key) ?? [];
      list.push(folder);
      byParent.set(key, list);
    }
    const ordered: { folder: LibraryFolder; depth: number }[] = [];
    const walk = (parent: number | "root", depth: number) => {
      const children = byParent.get(parent) ?? [];
      for (const folder of children) {
        ordered.push({ folder, depth });
        walk(folder.id, depth + 1);
      }
    };
    walk("root", 0);
    return ordered;
  }, [folders]);

  const acceptDrop = (event: DragEvent, target: FolderFilter) => {
    event.preventDefault();
    if (target === "all") return;
    const docId = event.dataTransfer.getData("application/x-lectio-doc");
    if (docId) {
      const id = Number(docId);
      if (Number.isFinite(id)) {
        onMoveDoc(id, typeof target === "number" ? target : null);
      }
      return;
    }
    const folderId = event.dataTransfer.getData("application/x-lectio-folder");
    if (folderId) {
      const id = Number(folderId);
      if (!Number.isFinite(id)) return;
      const parentId = typeof target === "number" ? target : null;
      if (parentId === id) return;
      onMoveFolder(id, parentId);
    }
  };

  const sortLabels: { id: NotebookSort; label: string }[] = [
    { id: "recent", label: "Plus récents" },
    { id: "alpha-asc", label: "Nom (A → Z)" },
    { id: "alpha-desc", label: "Nom (Z → A)" },
    { id: "pages", label: "Nombre de pages" },
  ];

  return (
    <div className="relative h-screen w-full overflow-hidden flex flex-col shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="paper-wash pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(64% 58% at 50% 45%, rgba(246, 247, 244, 0.68) 0%, rgba(246, 247, 244, 0.25) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <header className="relative z-10 w-full px-page-margin py-gutter-md border-b border-light-outline-variant shader-fallback-sage-subtle flex items-center justify-between gap-gutter-lg">
        <div className="flex items-center gap-gutter-sm shrink-0">
          <LectioBrandMark size={26} />
          <span className="font-headline text-headline-md text-light-on-surface tracking-tight">Lectio</span>
        </div>

        <div className="flex items-center gap-gutter-md">
          <div className="w-72 flex items-center gap-gutter-sm px-3.5 py-2 rounded-sm soft-field bg-light-surface-container-lowest focus-within:border-light-primary transition-colors duration-state-change ease-state-change">
            <span className="material-symbols-outlined text-body-md text-light-on-surface-variant shrink-0" aria-hidden="true">search</span>
            <input
              type="search"
              aria-label="Rechercher des notebooks"
              placeholder="Rechercher des notebooks"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="flex-1 min-w-0 border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0 focus:outline-none"
            />
          </div>

          <div className="inline-flex items-center rounded-sm soft-field bg-light-surface-container-lowest p-0.5 shrink-0" role="group" aria-label="Mode d’affichage">
            <button
              type="button"
              onClick={() => setLayout("grid")}
              aria-label="Affichage en mosaïque"
              className={
                layout === "grid"
                  ? "inline-flex items-center justify-center w-8 h-8 rounded-sm bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change"
                  : "inline-flex items-center justify-center w-8 h-8 rounded-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              }
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">grid_view</span>
            </button>
            <button
              type="button"
              onClick={() => setLayout("list")}
              aria-label="Affichage en liste"
              className={
                layout === "list"
                  ? "inline-flex items-center justify-center w-8 h-8 rounded-sm bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change"
                  : "inline-flex items-center justify-center w-8 h-8 rounded-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              }
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">view_list</span>
            </button>
          </div>

          <button
            type="button"
            onClick={openSettings}
            aria-label="Paramètres"
            className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-lg" aria-hidden="true">settings</span>
          </button>
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-page-margin py-gutter-xl flex flex-col gap-gutter-lg">
        {!ollamaAvailable && (
          <div
            role="status"
            className="flex items-start justify-between gap-gutter-md px-4 py-3 rounded-sm border border-light-outline-variant/55 bg-light-surface-container-lowest"
          >
            <div className="min-w-0">
              <p className="font-label text-label-sm font-semibold text-light-on-surface">
                Ollama n’est pas détecté
              </p>
              <p className="mt-0.5 font-body text-body-md text-light-on-surface-variant">
                Import et recherche restent disponibles. Le chat a besoin d’Ollama installé et lancé sur cet appareil.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button" className={secondaryButton} onClick={onRecheckOllama}>
                Revérifier
              </button>
              <button type="button" className={primaryButton} onClick={onInstallOllama}>
                Télécharger Ollama
              </button>
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-gutter-md">
          <div className="relative flex items-center gap-gutter-sm">
            <h1 className="font-headline text-headline-md text-light-on-surface">Mes notebooks</h1>
            <button
              type="button"
              onClick={() => setSortMenuOpen((v) => !v)}
              aria-label="Trier les notebooks"
              aria-expanded={sortMenuOpen}
              className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">sort</span>
            </button>

            <AnimatePresence>
              {sortMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.97 }}
                  transition={{ duration: 0.14 }}
                  className="absolute top-full left-0 mt-2 w-52 rounded-sm soft-menu p-1.5 z-30"
                  role="menu"
                >
                  <div className="px-2.5 py-1 font-mono text-mono-xs text-light-on-surface-variant">
                    Trier par
                  </div>
                  {sortLabels.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSortBy(opt.id);
                        setSortMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm transition-colors ${
                        sortBy === opt.id
                          ? "bg-light-primary text-light-on-primary"
                          : "text-light-on-surface hover:bg-light-surface-container"
                      }`}
                    >
                      <span>{opt.label}</span>
                      {sortBy === opt.id && (
                        <span className="material-symbols-outlined text-[15px]">check</span>
                      )}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onCreateFolder(null)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-sm border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
            >
              <span className="material-symbols-outlined text-body-lg" aria-hidden="true">create_new_folder</span>
              <span className="font-label text-label-lg">Nouveau dossier</span>
            </button>
            <button
              type="button"
              onClick={onNewNotebook}
              className="inline-flex items-center justify-center gap-2 px-5 py-2 rounded-sm bg-light-primary text-light-on-primary hover:bg-light-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary active:scale-95 transition-colors duration-state-change ease-state-change"
            >
              <span className="material-symbols-outlined text-body-lg" aria-hidden="true">add</span>
              <span className="font-label text-label-lg">Nouveau notebook</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Dossiers">
          {(
            [
              { id: "all" as const, label: "Tous", depth: 0 },
              { id: "root" as const, label: "Racine", depth: 0 },
              ...folderTree.map(({ folder, depth }) => ({
                id: folder.id as FolderFilter,
                label: folder.name,
                depth,
              })),
            ]
          ).map((chip) => {
            const selected = folderFilter === chip.id;
            return (
              <div key={String(chip.id)} className="relative" style={{ marginLeft: chip.depth * 8 }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  draggable={typeof chip.id === "number"}
                  onDragStart={(e) => {
                    if (typeof chip.id !== "number") return;
                    e.dataTransfer.setData("application/x-lectio-folder", String(chip.id));
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    acceptDrop(e, chip.id);
                  }}
                  onClick={() => setFolderFilter(chip.id)}
                  onContextMenu={(e) => {
                    if (typeof chip.id !== "number") return;
                    e.preventDefault();
                    setFolderMenuId(folderMenuId === chip.id ? null : chip.id);
                  }}
                  className={
                    selected
                      ? "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-light-primary text-light-on-primary font-label text-label-sm"
                      : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-light-outline-variant/55 bg-light-surface-container-lowest text-light-on-surface-variant hover:text-light-on-surface font-label text-label-sm"
                  }
                >
                  {typeof chip.id === "number" && (
                    <span className="material-symbols-outlined text-[15px]" aria-hidden="true">folder</span>
                  )}
                  <span>{chip.label}</span>
                </button>
                {typeof chip.id === "number" && folderMenuId === chip.id && (
                  <div className="absolute top-full left-0 mt-1 z-20 w-44 rounded-sm soft-menu p-1.5 flex flex-col">
                    <button
                      type="button"
                      onClick={() => {
                        const next = window.prompt("Renommer le dossier", chip.label);
                        setFolderMenuId(null);
                        if (next?.trim()) onRenameFolder(chip.id as number, next.trim());
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                    >
                      Renommer
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFolderMenuId(null);
                        onCreateFolder(chip.id as number);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                    >
                      Nouveau sous-dossier
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFolderMenuId(null);
                        if (window.confirm(`Supprimer le dossier « ${chip.label} » ? Les notebooks reviennent à la racine.`)) {
                          onDeleteFolder(chip.id as number);
                        }
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm text-light-error hover:bg-light-error-container/50"
                    >
                      Supprimer
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {cards.length === 0 ? (
          <div className="py-16 px-gutter-lg rounded-sm border border-dashed border-light-outline-variant/55 bg-light-surface-container-lowest/85 shadow-[0_10px_26px_-24px_rgba(59,82,73,0.3)] text-center flex flex-col items-center gap-gutter-md">
            <div className="w-12 h-12 rounded-sm border border-light-outline-variant/45 bg-light-surface-container flex items-center justify-center text-light-primary shadow-[0_1px_2px_rgba(59,82,73,0.04)]">
              <span className="material-symbols-outlined text-2xl" aria-hidden="true">menu_book</span>
            </div>
            <div className="space-y-1 max-w-md">
              <h2 className="font-headline text-title-md text-light-on-surface">
                {filter ? "Aucun notebook trouvé" : "Aucun notebook pour l’instant"}
              </h2>
              <p className="font-body text-body-md text-light-on-surface-variant">
                {filter
                  ? "Essayez un autre mot-clé pour retrouver votre cours."
                  : "Importez votre premier PDF pour créer un notebook local et commencer à poser vos questions."}
              </p>
            </div>
            {!filter && (
              <button
                type="button"
                onClick={onNewNotebook}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-sm bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-body-lg" aria-hidden="true">add</span>
                <span className="font-label text-label-lg">Importer un PDF</span>
              </button>
            )}
          </div>
        ) : (
        <div className={layout === "grid" ? "grid grid-cols-4 gap-gutter-md items-stretch" : "flex flex-col gap-gutter-sm"}>
          {cards.map((card) => {
            const isEmoji = !/^[a-z0-9_]+$/i.test(card.icon);
            return (
              <article
                key={card.key}
                draggable={card.docId !== null}
                onDragStart={(e) => {
                  if (card.docId === null) return;
                  e.dataTransfer.setData("application/x-lectio-doc", String(card.docId));
                  e.dataTransfer.effectAllowed = "move";
                }}
                onClick={() => {
                  setCardMenuKey(null);
                  openDocument(card.doc);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") openDocument(card.doc);
                }}
                role="button"
                tabIndex={0}
                className={
                  layout === "grid"
                    ? "relative group h-full notebook-card rounded-sm p-gutter-lg flex flex-col justify-between gap-gutter-lg cursor-pointer"
                    : "relative group notebook-card rounded-sm px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md cursor-pointer"
                }
              >
                <div className={layout === "grid" ? "flex items-start justify-between gap-gutter-sm" : "flex items-center gap-gutter-md order-2"}>
                  <div className="w-10 h-10 rounded-sm border border-light-outline-variant/40 notebook-icon flex items-center justify-center text-light-on-surface shrink-0">
                    {isEmoji ? (
                      <span className="text-lg leading-none">{card.icon}</span>
                    ) : (
                      <span className="material-symbols-outlined text-body-lg" aria-hidden="true">{card.icon}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Options du notebook"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCardMenuKey(cardMenuKey === card.key ? null : card.key);
                    }}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
                  >
                    <span className="material-symbols-outlined text-body-md" aria-hidden="true">more_vert</span>
                  </button>
                </div>

                <div className="flex flex-col gap-gutter-xs min-w-0">
                  <h2 className="font-title text-title-md text-light-on-surface truncate">{card.title}</h2>
                  <p className="font-mono text-mono-xs text-light-on-surface-variant tabular-nums">{card.meta}</p>
                </div>

                <AnimatePresence>
                  {cardMenuKey === card.key && (
                    <motion.div
                      initial={{ opacity: 0, y: -4, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.96 }}
                      transition={{ duration: 0.14 }}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute top-12 right-4 z-30 w-52 rounded-sm soft-menu p-1.5 flex flex-col gap-0.5"
                      role="menu"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuKey(null);
                          setRenameTarget({ key: card.key, docId: card.docId, title: card.title });
                          setRenameValue(card.title);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                      >
                        <span className="material-symbols-outlined text-[16px]">edit</span>
                        <span>Modifier le nom</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuKey(null);
                          setIconTarget({ key: card.key, docId: card.docId, title: card.title });
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                      >
                        <span className="material-symbols-outlined text-[16px]">add_reaction</span>
                        <span>Icône ou emoji</span>
                      </button>
                      {card.docId !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            setCardMenuKey(null);
                            onReindexDoc(card.docId!);
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                        >
                          <span className="material-symbols-outlined text-[16px]">refresh</span>
                          <span>Réindexer les vecteurs</span>
                        </button>
                      )}
                      {card.docId !== null && (
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => setMoveMenuKey(moveMenuKey === card.key ? null : card.key)}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                          >
                            <span className="material-symbols-outlined text-[16px]">drive_file_move</span>
                            <span>Déplacer vers…</span>
                          </button>
                          {moveMenuKey === card.key && (
                            <div className="absolute left-full top-0 ml-1 w-48 rounded-sm soft-menu p-1.5 z-40 max-h-56 overflow-y-auto">
                              <button
                                type="button"
                                onClick={() => {
                                  onMoveDoc(card.docId!, null);
                                  setMoveMenuKey(null);
                                  setCardMenuKey(null);
                                }}
                                className="w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                              >
                                Racine
                              </button>
                              {folders.map((folder) => (
                                <button
                                  key={folder.id}
                                  type="button"
                                  onClick={() => {
                                    onMoveDoc(card.docId!, folder.id);
                                    setMoveMenuKey(null);
                                    setCardMenuKey(null);
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                                >
                                  {folder.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="my-0.5 border-t border-light-outline-variant/45" />
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuKey(null);
                          if (card.docId !== null) {
                            if (window.confirm(`Supprimer définitivement « ${card.title} » ?`)) {
                              setDemoOverrides((prev) => {
                                if (!(card.key in prev)) return prev;
                                const next = { ...prev };
                                delete next[card.key];
                                return next;
                              });
                              onDeleteDoc(card.docId);
                            }
                          } else {
                            setDemoOverrides((prev) => ({
                              ...prev,
                              [card.key]: { ...prev[card.key], deleted: true },
                            }));
                          }
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left font-label text-label-sm text-light-error hover:bg-light-error-container/50"
                      >
                        <span className="material-symbols-outlined text-[16px]">delete</span>
                        <span>Supprimer</span>
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </article>
            );
          })}
        </div>
        )}
      </main>

      {/* Modale Renommer */}
      <AnimatePresence>
        {renameTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-[3px]"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-md rounded-sm soft-menu p-gutter-lg flex flex-col gap-gutter-md"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-body text-[18px] leading-6 font-semibold text-light-on-surface">Modifier le nom</h2>
                <button type="button" onClick={() => setRenameTarget(null)} className="inline-flex items-center justify-center w-8 h-8 rounded-sm text-light-on-surface-variant hover:text-light-on-surface">
                  <span className="material-symbols-outlined text-body-lg">close</span>
                </button>
              </div>
              <input
                autoFocus
                type="text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && renameValue.trim()) {
                    if (renameTarget.docId !== null) {
                      onRenameDoc(renameTarget.docId, renameValue.trim());
                    } else {
                      setDemoOverrides((prev) => ({
                        ...prev,
                        [renameTarget.key]: { ...prev[renameTarget.key], title: renameValue.trim() },
                      }));
                    }
                    setRenameTarget(null);
                  }
                }}
                className="w-full px-3 py-2 rounded-sm soft-field bg-light-surface-container-lowest font-body text-[14px] leading-5 text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  className="px-4 py-1.5 rounded-sm border border-light-outline-variant/60 bg-light-surface-container-lowest text-label-sm text-light-on-surface hover:bg-light-surface-container"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={!renameValue.trim()}
                  onClick={() => {
                    if (renameTarget.docId !== null) {
                      onRenameDoc(renameTarget.docId, renameValue.trim());
                    } else {
                      setDemoOverrides((prev) => ({
                        ...prev,
                        [renameTarget.key]: { ...prev[renameTarget.key], title: renameValue.trim() },
                      }));
                    }
                    setRenameTarget(null);
                  }}
                  className="px-4 py-1.5 rounded-sm bg-light-primary text-light-on-primary hover:bg-light-primary-container text-label-sm disabled:opacity-50"
                >
                  Enregistrer
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modale Icône / Emoji */}
      <AnimatePresence>
        {iconTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-[3px]"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-md rounded-sm soft-menu p-gutter-lg flex flex-col gap-gutter-md"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-body text-[18px] leading-6 font-semibold text-light-on-surface">Icône pour « {iconTarget.title} »</h2>
                <button type="button" onClick={() => setIconTarget(null)} className="inline-flex items-center justify-center w-8 h-8 rounded-sm text-light-on-surface-variant hover:text-light-on-surface">
                  <span className="material-symbols-outlined text-body-lg">close</span>
                </button>
              </div>
              <div className="grid grid-cols-5 gap-2">
                {EMOJI_PRESETS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => saveIcon(iconTarget.key, iconTarget.docId, emoji)}
                    className="h-11 rounded-sm soft-field bg-light-surface-container-low hover:bg-light-surface-container text-xl flex items-center justify-center transition-colors"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customEmoji}
                  onChange={(e) => setCustomEmoji(e.target.value)}
                  placeholder="Ou collez un emoji personnalisé…"
                  className="flex-1 px-3 py-2 rounded-sm soft-field bg-light-surface-container-lowest font-body text-[14px] leading-5 text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!customEmoji.trim()}
                  onClick={() => saveIcon(iconTarget.key, iconTarget.docId, customEmoji.trim())}
                  className="px-4 py-2 rounded-sm bg-light-primary text-light-on-primary text-label-sm disabled:opacity-50"
                >
                  Appliquer
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ============================================================================
   ÉCRAN 4 : Espace de travail - Lectio (4_workspace.raw.html)
============================================================================ */
function WorkspaceScreen({
  activeDoc,
  documents,
  workspaces,
  activeWorkspaceId,
  onWorkspaceChange,
  onCreateWorkspace,
  chatModel,
  availableModels,
  onModelChange,
  audioStudioAvailable: _audioStudioAvailable,
  whisperAvailable,
  onImportPdf,
  goHome,
  openSettings,
}: {
  activeDoc: LibraryDocument | null;
  documents: LibraryDocument[];
  workspaces: Workspace[];
  activeWorkspaceId: number;
  onWorkspaceChange: (id: number) => void;
  onCreateWorkspace: (name: string) => void;
  chatModel: string;
  availableModels: string[];
  onModelChange: (model: string) => void;
  audioStudioAvailable: boolean;
  whisperAvailable: boolean;
  onImportPdf: () => void;
  goHome: () => void;
  openSettings: (tab?: SettingsTabKey) => void;
}) {
  const [question, setQuestion] = useState("");
  const [effort, setEffort] = useState<ReasoningEffort>("Équilibré");
  const [leftOpen, setLeftOpen] = useState(
    () => window.localStorage.getItem("lectio_left_open") !== "0"
  );
  const [rightOpen, setRightOpen] = useState(
    () => window.localStorage.getItem("lectio_right_open") !== "0"
  );
  useEffect(() => {
    window.localStorage.setItem("lectio_left_open", leftOpen ? "1" : "0");
  }, [leftOpen]);
  useEffect(() => {
    window.localStorage.setItem("lectio_right_open", rightOpen ? "1" : "0");
  }, [rightOpen]);
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [chatTitle, setChatTitle] = useState<string>(
    activeDoc ? activeDoc.title : "Complexité des arbres AVL"
  );
  const [editingTitle, setEditingTitle] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [_activeRun, setActiveRun] = useState<{ sessionId: number; lastSeq: number } | null>(null);
  const livePair = useSyncExternalStore(
    liveRunStore.subscribe,
    liveRunStore.getSnapshot,
    liveRunStore.getSnapshot
  );
  const displayMessages = useMemo(
    () => composedThread(messages, livePair),
    [messages, livePair]
  );
  const isRunning = livePair !== null;
  const busy = loading || isRunning;
  const visibleChatMessages = useMemo(
    () => displayMessages.filter((msg) => !(msg.role === "assistant" && msg.content.trim() === "")),
    [displayMessages]
  );
  const lastAssistantMessage = useMemo(
    () => [...visibleChatMessages].reverse().find((m) => m.role === "assistant"),
    [visibleChatMessages]
  );
  const [streamError, setStreamError] = useState<{ title: string; detail: string } | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const lastAttemptRef = useRef<{
    question: string;
    opts?: { webSearch: boolean; effort: ReasoningEffort };
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [feedbackState, setFeedbackState] = useState<{
    messageId: number | null;
    choice: "up" | "down" | null;
    dismissed: boolean;
  }>({ messageId: null, choice: null, dismissed: false });

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [studioLoading, setStudioLoading] = useState(false);
  const [studioAlert, setStudioAlert] = useState<{ label: string; tab: SettingsTabKey } | null>(null);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [studioFormats, setStudioFormats] = useState<StudioFormat[]>([]);
  const [studioComposer, setStudioComposer] = useState<StudioFormat | null>(null);
  const [studioPrompt, setStudioPrompt] = useState("");
  const [studioToast, setStudioToast] = useState<string | null>(null);
  const artifactStatusSeen = useRef<Record<number, string>>({});
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [activeArtifactId, setActiveArtifactId] = useState<number | null>(null);
  const [activeNoteId, setActiveNoteId] = useState<number | null>(null);
  const [rightWidth, setRightWidth] = useState<number>(384);
  const [isResizingRight, setIsResizingRight] = useState(false);
  const [quizLevel, setQuizLevel] = useState<"Facile" | "Intermédiaire" | "Difficile">("Intermédiaire");
  const [quizCount, setQuizCount] = useState<number>(5);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [previewPage, setPreviewPage] = useState<{ pageNo: number; src: string | null } | null>(null);
  const [citationPanel, setCitationPanel] = useState<{
    chunkId: number;
    text: string | null;
    pageNo: number;
    documentId: number | null;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    activeDoc ? [activeDoc.id] : documents.map((d) => d.id)
  );
  const [sourceQuery, setSourceQuery] = useState("");
  const visibleSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((doc) => doc.title.toLowerCase().includes(q));
  }, [documents, sourceQuery]);

  useEffect(() => {
    if (activeDoc) {
      setChatTitle(activeDoc.title);
    }
  }, [activeDoc]);

  useEffect(() => {
    if (activeDoc && !selectedIds.includes(activeDoc.id)) {
      setSelectedIds((prev) => [...prev, activeDoc.id]);
    }
  }, [activeDoc, selectedIds]);

  useEffect(() => {
    if (!isTauri() || !activeDoc) {
      setSessions([]);
      setSessionId(null);
      setMessages([]);
      setNotes([]);
      return;
    }

    let cancelled = false;
    async function initWorkspace() {
      if (!activeDoc) return;
      liveRunStore.setPair(null);
      setStreamError(null);
      setIsRetrying(false);
      setSearchQuery("");
      setSearchOpen(false);
      let list = await invoke<Session[]>("list_sessions", { documentId: activeDoc.id });
      if (cancelled) return;
      if (list.length === 0) {
        const created = await invoke<Session>("create_session", {
          documentId: activeDoc.id,
          title: `Session · ${activeDoc.title}`,
        });
        if (cancelled) return;
        list = [created];
      }
      setSessions(list);
      setSessionId(list[0].id);
      const history = await invoke<Message[]>("get_session_messages", { sessionId: list[0].id });
      if (cancelled) return;
      setMessages(history);
      const savedNotes = await invoke<NoteItem[]>("list_notes", { documentId: activeDoc.id });
      if (cancelled) return;
      setNotes(savedNotes);
      void refreshStudioFormats();
      void refreshArtifacts();
    }

    void initWorkspace();
    return () => {
      cancelled = true;
    };
  }, [activeDoc]);

  useEffect(() => {
    if (!isTauri() || sessionId === null) return;
    let cancelled = false;

    const applyFrame = (seq: number, frame: ChatStreamEvent) => {
      setActiveRun((prev) => (prev ? { ...prev, lastSeq: seq } : prev));
      switch (frame.type) {
        case "accepted":
          if (liveRunStore.pair) {
            const [user, assistant] = liveRunStore.pair;
            liveRunStore.setPair([
              { ...user, id: frame.payload.userMessageId },
              { ...assistant, id: frame.payload.assistantMessageId },
            ]);
          }
          break;
        case "delta":
          liveRunStore.appendAssistant(frame.payload.text);
          break;
        case "thought":
          liveRunStore.appendThought(frame.payload.text);
          break;
        case "citations":
          if (liveRunStore.pair) {
            const [user, assistant] = liveRunStore.pair;
            liveRunStore.setPair([user, { ...assistant, citations: frame.payload.items }]);
          }
          break;
        case "completed":
          liveRunStore.updateAssistant(frame.payload.text);
          break;
        case "error":
          console.error("Chat error:", frame.payload.message);
          setStreamError({
            title: "Réponse indisponible",
            detail: frame.payload.message,
          });
          break;
        case "done":
          setActiveRun(null);
          setLoading(false);
          setIsRetrying(false);
          void invoke<Message[]>("get_session_messages", { sessionId })
            .then((history) => {
              const thought = liveRunStore.pair?.[1].thought;
              const assistantId = liveRunStore.pair?.[1].id;
              const merged =
                thought && assistantId
                  ? history.map((msg) =>
                      msg.id === assistantId ? { ...msg, thought } : msg
                    )
                  : history;
              setMessages(merged.length > 0 ? merged : []);
              liveRunStore.setPair(null);
            })
            .catch(() => {
              liveRunStore.setPair(null);
              setLoading(false);
            });
          break;
        default:
          break;
      }
    };

    const unlistenPromise = listen<ChatStreamEnvelope>(
      "chat-stream",
      (event) => {
        const envelope = event.payload;
        if (envelope.sessionId !== sessionId) return;
        applyFrame(envelope.seq, envelope.event);
      }
    );

    // Rejoue les frames manquées uniquement si un run est réellement en cours.
    // Le registre backend conserve les frames après `done` : un run terminé
    // ne doit jamais être rejoué (risque de duplication du dernier message).
    void invoke<[number, ChatStreamEvent][]>("follow_run", {
      sessionId,
      after: 0,
    })
      .then(async (frames) => {
        if (cancelled) return;
        const isRunning =
          frames.some(([, f]) => f.type === "accepted" || f.type === "delta" || f.type === "thought") &&
          !frames.some(([, f]) => f.type === "done" || f.type === "error");
        if (!isRunning) return;
        // Après rechargement le pair optimiste est vide : on le reconstruit depuis
        // l'historique persisté avant d'appliquer les frames rejouées.
        if (!liveRunStore.pair) {
          try {
            const history = await invoke<Message[]>("get_session_messages", { sessionId });
            if (cancelled) return;
            const lastUser = [...history].reverse().find((m) => m.role === "user");
            const lastAssistant = [...history].reverse().find((m) => m.role === "assistant");
            if (lastUser && lastAssistant && !liveRunStore.pair) {
              liveRunStore.setPair([lastUser, lastAssistant]);
            }
          } catch {
            // Les frames rejouées s'appliquent quand même à l'historique persisté.
          }
        }
        for (const [seq, frame] of frames) {
          if (cancelled) return;
          applyFrame(seq, frame);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [sessionId]);

  const handleSend = async (
    textArg?: string,
    opts?: { webSearch: boolean; effort: ReasoningEffort },
    retryOf?: number | null
  ) => {
    const trimmed = (textArg ?? question).trim();
    if (!trimmed || !isTauri() || sessionId === null || busy) return;
    if (selectedIds.length === 0) {
      setStreamError({
        title: "Aucune source sélectionnée",
        detail: "Sélectionnez au moins un document dans le panneau Sources.",
      });
      return;
    }
    lastAttemptRef.current = {
      question: trimmed,
      opts: { webSearch: opts?.webSearch ?? false, effort: opts?.effort ?? effort },
    };
    setStreamError(null);
    setIsRetrying(Boolean(retryOf));
    setLoading(true);
    setQuestion("");
    setActiveRun(null);
    // Le backend supprime le tour retryé (assistant + question précédente) puis
    // crée deux nouveaux IDs : retirer l'ancien tour de l'état local évite un
    // affichage en double pendant que le pair optimiste est actif.
    if (retryOf) {
      const idx = messages.findIndex((m) => m.id === retryOf);
      const prevUser =
        idx > 0
          ? [...messages.slice(0, idx)].reverse().find((m) => m.role === "user")
          : undefined;
      setMessages((prev) => prev.filter((m) => m.id !== retryOf && m.id !== prevUser?.id));
    }
    const stamp = Date.now();
    liveRunStore.setPair([
      { id: -stamp, sessionId, role: "user", content: trimmed, createdAt: stamp, citations: [] },
      { id: -stamp - 1, sessionId, role: "assistant", content: "", createdAt: stamp, citations: [] },
    ]);
    // ask_document démarre un run en arrière-plan et retourne immédiatement les IDs.
    void invoke<StartRunDto>("ask_document", {
      sessionId,
      documentIds: selectedIds,
      question: trimmed,
      chatModel,
      effort: opts?.effort ?? effort,
      retryOf: retryOf ?? null,
    })
      .then((dto) => {
        setActiveRun({ sessionId: dto.sessionId, lastSeq: 0 });
      })
      .catch((err) => {
        console.error(err);
        setStreamError({
          title: "Envoi impossible",
          detail: typeof err === "string" && err.trim()
            ? err
            : "La question n’a pas pu être transmise au moteur local.",
        });
        setIsRetrying(false);
        liveRunStore.setPair(null);
        setLoading(false);
      });
  };

  const handleStop = async () => {
    if (!isTauri() || sessionId === null) return;
    try {
      await invoke("stop_run", { sessionId });
    } catch (err) {
      setStreamError({ title: "Arrêt impossible", detail: String(err) });
    }
  };

  const selectSession = async (s: Session) => {
    liveRunStore.setPair(null);
    setStreamError(null);
    setIsRetrying(false);
    setSearchQuery("");
    setSearchOpen(false);
    setSessionId(s.id);
    setChatTitle(s.title);
    if (!isTauri()) return;
    try {
      const history = await invoke<Message[]>("get_session_messages", { sessionId: s.id });
      setMessages(history);
    } catch (err) {
      setStreamError({ title: "Historique indisponible", detail: String(err) });
    }
  };

  const handleNewSession = async () => {
    if (!isTauri() || !activeDoc) return;
    liveRunStore.setPair(null);
    setStreamError(null);
    setIsRetrying(false);
    setSearchQuery("");
    setSearchOpen(false);
    const nextNumber =
      sessions.reduce((max, s) => {
        const m = s.title.match(/^Session (\d+)$/);
        return m ? Math.max(max, Number(m[1])) : max;
      }, 0) + 1;
    try {
      const created = await invoke<Session>("create_session", {
        documentId: activeDoc.id,
        title: `Session ${nextNumber}`,
      });
      setSessions((prev) => [created, ...prev]);
      setSessionId(created.id);
      setChatTitle(created.title);
      setMessages([]);
    } catch (err) {
      setStreamError({ title: "Création impossible", detail: String(err) });
    }
  };

  const handleDeleteSession = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke("delete_session", { sessionId: id });
      const remaining = sessions.filter((s) => s.id !== id);
      setSessions(remaining);
      if (sessionId === id) {
        if (remaining[0]) {
          void selectSession(remaining[0]);
        } else {
          setSessionId(null);
          setMessages([]);
        }
      }
    } catch (err) {
      setStreamError({ title: "Suppression impossible", detail: String(err) });
    }
  };

  const commitTitleRename = async () => {
    setEditingTitle(false);
    const trimmed = chatTitle.trim();
    if (!trimmed || !isTauri() || sessionId === null) return;
    const previousTitle = sessions.find((s) => s.id === sessionId)?.title ?? chatTitle;
    try {
      await invoke("rename_session", { sessionId, title: trimmed });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, title: trimmed } : s)));
    } catch (err) {
      setChatTitle(previousTitle);
      setStreamError({ title: "Renommage impossible", detail: String(err) });
    }
  };

  const handleCreateNote = async () => {
    if (!isTauri() || !noteBody.trim()) return;
    try {
      const created = await invoke<NoteItem>("create_note", {
        documentId: activeDoc ? activeDoc.id : null,
        title: noteTitle.trim() || "Note de lecture",
        content: noteBody.trim(),
      });
      setNoteTitle("");
      setNoteBody("");
      setNoteModalOpen(false);
      const savedNotes = await invoke<NoteItem[]>("list_notes", {
        documentId: activeDoc ? activeDoc.id : null,
      });
      setNotes(savedNotes);
      setActiveArtifactId(null);
      setActiveNoteId(created.id);
      setRightOpen(true);
    } catch (err) {
      setStudioToast(`Création impossible : ${String(err)}`);
    }
  };

  const handleDeleteNote = async (noteId: number) => {
    if (!isTauri()) return;
    try {
      await invoke("delete_note", { noteId });
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
    } catch (err) {
      setStudioToast(`Suppression impossible : ${String(err)}`);
    }
  };

  const refreshArtifacts = async () => {
    if (!isTauri()) return;
    try {
      const list = await invoke<Artifact[]>("list_artifacts", { documentId: null });
      setArtifacts(list);
    } catch {
      // Le panneau Studio reste utilisable hors Tauri (aperçu navigateur).
    }
  };

  const refreshStudioFormats = async () => {
    if (!isTauri()) return;
    try {
      setStudioFormats(await invoke<StudioFormat[]>("list_studio_formats"));
    } catch {
      setStudioFormats([]);
    }
  };

  // Toast quand un job passe de pending/processing à ready/failed.
  useEffect(() => {
    for (const artifact of artifacts) {
      const previous = artifactStatusSeen.current[artifact.id];
      if (
        previous &&
        (previous === "pending" || previous === "processing") &&
        artifact.status !== previous
      ) {
        setStudioToast(
          artifact.status === "ready"
            ? `« ${artifact.title} » est prêt`
            : artifact.status === "failed"
              ? `« ${artifact.title} » a échoué`
              : null
        );
      }
      artifactStatusSeen.current[artifact.id] = artifact.status;
    }
    if (studioToast) {
      const timer = window.setTimeout(() => setStudioToast(null), 4000);
      return () => window.clearTimeout(timer);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifacts]);

  // Booléen stable : évite de détruire/recréer le timer à chaque maj de `artifacts`.
  const hasRunningArtifacts = useMemo(
    () => artifacts.some((a) => a.status === "pending" || a.status === "processing"),
    [artifacts]
  );

  // Polling de secours tant qu'un job tourne (l'événement Tauri fait foi en plus).
  useEffect(() => {
    if (!hasRunningArtifacts) return;
    const timer = window.setInterval(() => void refreshArtifacts(), 2000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRunningArtifacts]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void listen("studio-artifact-updated", () => void refreshArtifacts())
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => undefined);
    return () => unlisten?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createStudioJob = async (format?: StudioFormat) => {
    const job = format ?? studioComposer;
    if (!isTauri() || !job || selectedIds.length === 0 || studioLoading) return;
    setStudioLoading(true);
    try {
      const options: Record<string, unknown> = {};
      if (job.key === "quiz") {
        options.difficulty = quizLevel;
        options.questionCount = quizCount;
      }
      const created = await invoke<Artifact>("create_studio_job", {
        documentIds: selectedIds,
        format: job.key,
        prompt: studioPrompt.trim() || null,
        options: Object.keys(options).length > 0 ? options : null,
        chatModel,
      });
      setStudioComposer(null);
      setStudioPrompt("");
      setActiveNoteId(null);
      setArtifacts((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setActiveArtifactId(created.id);
      setRightOpen(true);
      await refreshArtifacts();
    } catch (err) {
      setStudioAlert({ label: job.label, tab: "studio" });
      setStudioToast(String(err));
    } finally {
      setStudioLoading(false);
    }
  };

  const regenerateArtifact = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke<Artifact>("regenerate_artifact", { artifactId: id });
      await refreshArtifacts();
    } catch (err) {
      setStudioToast(`Régénération impossible : ${String(err)}`);
    }
  };

  const cancelArtifact = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke<Artifact>("cancel_artifact", { artifactId: id });
      await refreshArtifacts();
    } catch (err) {
      setStudioToast(`Annulation impossible : ${String(err)}`);
    }
  };

  const deleteArtifact = async (id: number) => {
    if (!isTauri()) return;
    try {
      await invoke("delete_artifact", { artifactId: id });
      setArtifacts((prev) => prev.filter((a) => a.id !== id));
    } catch (err) {
      setStudioToast(`Suppression impossible : ${String(err)}`);
    }
  };

  const downloadArtifact = async (id: number, role: string) => {
    if (!isTauri()) return;
    try {
      const file = await invoke<{ mimeType: string; filename: string; base64: string }>(
        "read_artifact_file",
        { artifactId: id, role }
      );
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: file.mimeType }));
      const link = document.createElement("a");
      link.href = url;
      link.download = file.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setStudioToast("Fichier introuvable pour cet artefact.");
    }
  };

  const openCitationPanel = async (chunkId: number, pageNo: number, documentId?: number | null) => {
    setCitationPanel({ chunkId, text: null, pageNo, documentId: documentId ?? null });
    if (!isTauri()) return;
    try {
      const chunk = await invoke<{ chunkId: number; documentId: number; pageNo: number; text: string }>(
        "get_citation_chunk",
        { chunkId }
      );
      setCitationPanel({
        chunkId: chunk.chunkId,
        text: chunk.text,
        pageNo: chunk.pageNo,
        documentId: chunk.documentId,
      });
    } catch {
      // Le panneau garde la référence minimale (page) si le texte échoue.
    }
  };

  const openPagePreview = async (pageNo: number, docId?: number | null) => {
    setRightOpen(true);
    const targetDocId = docId ?? activeDoc?.id ?? selectedIds[0] ?? null;
    if (targetDocId === null || !isTauri()) {
      setPreviewPage({ pageNo, src: null });
      return;
    }
    try {
      const src = await invoke<string>("render_document_page", {
        documentId: targetDocId,
        pageNo,
        width: 900,
      });
      setPreviewPage({ pageNo, src });
    } catch {
      setPreviewPage({ pageNo, src: null });
    }
  };

  const studioFormatIcons: Record<string, string> = {
    summary: "article",
    docx: "description",
    xlsx: "table_chart",
    pdf: "picture_as_pdf",
    flashcards: "style",
    quiz: "quiz",
    podcast: "podcasts",
  };
  const fallbackStudioFormats: StudioFormat[] = [
    "summary",
    "docx",
    "xlsx",
    "pdf",
    "flashcards",
    "quiz",
    "podcast",
  ].map((key) => ({
    key,
    label: key,
    requiresModelTypes: ["text_gen"],
    available: true,
    unavailableReason: null,
  }));
  const hiddenStudioFormats = new Set(["mindmap", "html", "image", "infographic", "comic", "pptx"]);
  const studioTiles = (studioFormats.length > 0 ? studioFormats : fallbackStudioFormats)
    .filter((format) => !hiddenStudioFormats.has(format.key))
    .map((format) => ({
      icon: studioFormatIcons[format.key] ?? "description",
      label: format.label ?? artifactKindLabel(format.key),
      format,
      configured: format.available,
    }));

  const sourceCount = documents.length > 0 ? selectedIds.length : 3;

  const mapEntries = useMemo<ConversationMapEntry[]>(
    () =>
      visibleChatMessages
        .filter((msg) => msg.role === "user" && msg.content.trim().length > 0)
        .map((msg, index) => ({
          id: String(msg.id),
          title: `Question ${index + 1}`,
          preview: msg.content
            .replace(/\[citation:\d+\]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180),
        })),
    [visibleChatMessages]
  );

  const searchHits = useMemo<SearchHit[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    if (displayMessages.length === 0) return [];
    const total = displayMessages.length;
    const normalize = (value: string) =>
      value.replace(/\[citation:\d+\]/g, "").replace(/\s+/g, " ");
    const hits: SearchHit[] = [];
    displayMessages.forEach((msg, index) => {
      if (!msg.content.trim()) return;
      const haystack = msg.content.toLowerCase();
      let from = 0;
      let pos = haystack.indexOf(q, from);
      while (pos !== -1) {
        const before = normalize(msg.content.slice(Math.max(0, pos - 36), pos));
        const after = normalize(
          msg.content.slice(pos + q.length, pos + q.length + 44)
        );
        hits.push({
          id: `${msg.id}:${pos}`,
          before: (pos > 36 ? "…" : "") + before,
          match: msg.content.slice(pos, pos + q.length),
          after: after + (pos + q.length + 44 < msg.content.length ? "…" : ""),
          position: Math.round((index / total) * 100),
        });
        from = pos + Math.max(1, q.length);
        pos = haystack.indexOf(q, from);
      }
    });
    return hits;
  }, [displayMessages, searchQuery]);

  const activeSearchHit =
    searchHits.length > 0
      ? searchHits[Math.min(activeSearchIndex, searchHits.length - 1)]
      : undefined;
  const activeSearchMessageId = activeSearchHit?.id.split(":")[0];
  const isEmptyConversation = visibleChatMessages.length === 0 && !busy;
  const chatError = !busy
    ? streamError ??
      (lastAssistantMessage && lastAssistantMessage.content.trim() === ""
        ? {
            title: "Réponse interrompue",
            detail: "La génération s’est arrêtée avant de produire une réponse.",
          }
        : null)
    : null;
  const feedbackTarget =
    !busy && lastAssistantMessage && lastAssistantMessage.content.trim().length > 0
      ? lastAssistantMessage
      : undefined;
  const feedbackTargetId = feedbackTarget?.id ?? null;

  useEffect(() => {
    if (!searchOpen || !activeSearchMessageId) return;
    const node = document.getElementById(`chat-msg-${activeSearchMessageId}`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [searchOpen, searchQuery, activeSearchIndex, activeSearchMessageId]);

  useEffect(() => {
    if (feedbackTargetId === null) {
      setFeedbackState({ messageId: null, choice: null, dismissed: false });
      return;
    }
    let stored: "up" | "down" | null = null;
    try {
      const raw = window.localStorage.getItem(`lectio_feedback_${feedbackTargetId}`);
      if (raw === "up" || raw === "down") stored = raw;
    } catch {
      stored = null;
    }
    setFeedbackState({ messageId: feedbackTargetId, choice: stored, dismissed: false });
  }, [feedbackTargetId]);

  const saveFeedback = (choice: "up" | "down") => {
    if (feedbackTargetId === null) return;
    try {
      window.localStorage.setItem(`lectio_feedback_${feedbackTargetId}`, choice);
    } catch {
      // Le retour reste affiché localement même si le stockage est indisponible.
    }
    setFeedbackState((prev) => ({ ...prev, choice }));
  };

  const stepSearch = (delta: number) => {
    if (searchHits.length === 0) return;
    setActiveSearchIndex((index) => {
      const current = Math.min(index, searchHits.length - 1);
      return (current + delta + searchHits.length) % searchHits.length;
    });
  };

  const retryLastTurn = () => {
    if (lastAssistantMessage && lastAssistantMessage.id > 0) {
      const index = displayMessages.findIndex((m) => m.id === lastAssistantMessage.id);
      const previous = index > 0 ? displayMessages[index - 1] : undefined;
      if (previous?.role === "user") {
        lastAttemptRef.current = { question: previous.content, opts: undefined };
        void handleSend(previous.content, undefined, lastAssistantMessage.id);
        return;
      }
    }
    const attempt = lastAttemptRef.current;
    if (attempt) void handleSend(attempt.question, attempt.opts);
  };

  const composer = (
    <PromptInputBox
      value={question}
      onValueChange={setQuestion}
      onSend={(msg, opts) => void handleSend(msg, opts)}
      onStop={() => void handleStop()}
      isLoading={busy && sessionId !== null}
      chatModel={chatModel}
      availableModels={availableModels}
      onModelChange={onModelChange}
      effort={effort}
      onEffortChange={setEffort}
      activeSourcesCount={sourceCount}
      whisperAvailable={whisperAvailable}
      onDictationNotice={(message) => setStudioToast(message)}
    />
  );

  const feedbackFooter =
    feedbackTarget && feedbackState.messageId === feedbackTarget.id && !feedbackState.dismissed ? (
      <div className="w-full max-w-md mx-auto">
        {feedbackState.choice ? (
          <p className="text-center font-body text-[12px] leading-5 text-light-on-surface-variant">
            Merci pour votre retour.
          </p>
        ) : (
          <FeedbackBar
            title="Cette réponse vous a-t-elle été utile ?"
            icon={<MessageSquareText className="w-4 h-4 text-light-primary" aria-hidden="true" />}
            onHelpful={() => saveFeedback("up")}
            onNotHelpful={() => saveFeedback("down")}
            onClose={() => setFeedbackState((prev) => ({ ...prev, dismissed: true }))}
          />
        )}
      </div>
    ) : undefined;

  return (
    <div className="relative h-screen w-full overflow-hidden flex flex-col shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="paper-wash pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(64% 58% at 50% 45%, rgba(246, 247, 244, 0.72) 0%, rgba(246, 247, 244, 0.30) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      {/* Top Global Window Bar */}
      <header className="relative z-10 w-full h-10 px-gutter-sm border-b border-light-outline-variant shader-fallback-sage flex items-center justify-between shrink-0">
        <div className="flex items-center gap-gutter-xs">
          <button
            type="button"
            onClick={() => setLeftOpen((v) => !v)}
            aria-label="Afficher ou masquer la barre latérale"
            className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">dock_to_right</span>
          </button>
          <button
            type="button"
            onClick={goHome}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface font-label text-label-sm transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">arrow_back</span>
            <span>Mes notebooks</span>
          </button>
        </div>

        <div className="flex items-center gap-gutter-xs">
          <button
            type="button"
            aria-label="Mises à jour locales"
            className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">arrow_circle_up</span>
          </button>
          <button
            type="button"
            onClick={() => setRightOpen((v) => !v)}
            aria-label="Afficher ou masquer le panneau Studio"
            className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">dock_to_left</span>
          </button>
        </div>
      </header>

      {/* Main 3-Column Desktop Workspace */}
      <div className="relative z-10 flex-1 min-h-0 flex min-w-0 overflow-hidden p-2 gap-2">
        {/* 1. Left Sidebar: Sources Panel */}
        <AnimatePresence initial={false}>
          {leftOpen && (
            <motion.aside
              key="left-sidebar"
              initial={{ width: 0, opacity: 0, x: -16 }}
              animate={{ width: 352, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: -16 }}
              transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
              aria-label="Sources du notebook"
              className="shrink-0 h-full min-h-0 overflow-hidden bg-light-surface-container-low/55 backdrop-blur-sm rounded-xl flex flex-col"
            >
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="shrink-0">
              <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">Sources</h2>
              </div>

              <div className="px-gutter-sm pt-gutter-sm pb-gutter-xs border-b border-light-outline-variant flex flex-col gap-gutter-xs">
                <label htmlFor="workspace-select" className="font-label text-label-sm text-light-on-surface-variant">
                  Espace de travail
                </label>
                <div className="flex items-center gap-gutter-xs">
                  <select
                    id="workspace-select"
                    value={activeWorkspaceId}
                    onChange={(e) => onWorkspaceChange(Number(e.target.value))}
                    className="flex-1 min-w-0 px-2 py-1.5 rounded-sm bg-light-surface-container-lowest border border-light-outline-variant font-body text-body-md text-light-on-surface"
                  >
                    {workspaces.map((workspace) => (
                      <option key={workspace.id} value={workspace.id}>
                        {workspace.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label="Créer un espace de travail"
                    onClick={() => setCreatingWorkspace((v) => !v)}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-sm border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container transition-colors"
                  >
                    <span className="material-symbols-outlined text-body-md" aria-hidden="true">add</span>
                  </button>
                </div>
                {creatingWorkspace && (
                  <form
                    className="flex items-center gap-gutter-xs"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const name = workspaceName.trim();
                      if (!name) return;
                      onCreateWorkspace(name);
                      setWorkspaceName("");
                      setCreatingWorkspace(false);
                    }}
                  >
                    <input
                      type="text"
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      placeholder="Nom du workspace"
                      className="flex-1 min-w-0 px-2 py-1 rounded-sm bg-light-surface-container-lowest border border-light-outline-variant font-body text-body-sm text-light-on-surface"
                    />
                    <button
                      type="submit"
                      className="px-2.5 py-1 rounded-sm bg-light-primary text-light-on-primary font-label text-label-sm"
                    >
                      Créer
                    </button>
                  </form>
                )}
              </div>

              <div className="px-gutter-sm pt-gutter-md grid grid-cols-2 gap-gutter-xs">
                <button
                  type="button"
                  onClick={onImportPdf}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
                >
                  <span className="material-symbols-outlined text-body-md shrink-0" aria-hidden="true">add</span>
                  <span className="font-label text-label-sm whitespace-nowrap">Ajouter des sources</span>
                </button>
                <button
                  type="button"
                  onClick={() => setNoteModalOpen(true)}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
                >
                  <span className="material-symbols-outlined text-body-md shrink-0" aria-hidden="true">add</span>
                  <span className="font-label text-label-sm whitespace-nowrap">Créer une note</span>
                </button>
              </div>

              

              <div className="px-gutter-sm pt-gutter-md pb-gutter-xs flex flex-col gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm px-2.5 py-1.5 rounded-sm soft-field bg-light-surface-container-lowest">
                  <span className="material-symbols-outlined text-body-md text-light-on-surface-variant shrink-0" aria-hidden="true">
                    search
                  </span>
                  <input
                    type="search"
                    aria-label="Rechercher des sources"
                    placeholder="Rechercher des sources"
                    value={sourceQuery}
                    onChange={(e) => setSourceQuery(e.target.value)}
                    className="flex-1 min-w-0 border-0 bg-transparent p-0 font-body text-body-sm text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0 focus:outline-none"
                  />
                </div>
                <label className="inline-flex items-center justify-end gap-gutter-sm cursor-pointer select-none px-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface">Tout sélectionner</span>
                  <input
                    type="checkbox"
                    checked={documents.length > 0 && selectedIds.length === documents.length}
                    onChange={() =>
                      setSelectedIds(selectedIds.length === documents.length ? [] : documents.map((d) => d.id))
                    }
                    className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary"
                  />
                </label>
              </div>

              <ul className="px-gutter-sm py-gutter-xs flex flex-col gap-0.5 max-h-48 overflow-y-auto workspace-scroll" aria-label="Liste des sources importées">
                {documents.length === 0 ? (
                  <li className="px-gutter-sm py-2 font-body text-body-sm text-light-on-surface-variant">
                    Aucune source importée. Utilisez « Ajouter des sources ».
                  </li>
                ) : visibleSources.length === 0 ? (
                  <li className="px-gutter-sm py-2 font-body text-body-sm text-light-on-surface-variant">
                    Aucune source ne correspond à « {sourceQuery.trim()} ».
                  </li>
                ) : (
                  visibleSources.map((doc) => (
                    <li key={doc.id}>
                      <label className="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 rounded-sm hover:bg-light-surface-container cursor-pointer transition-colors duration-state-change ease-state-change">
                        <span className="flex items-center gap-gutter-sm min-w-0">
                          <span className="material-symbols-outlined text-body-lg text-light-on-surface shrink-0" aria-hidden="true">picture_as_pdf</span>
                          <span className="font-body text-body-md text-light-on-surface truncate">{doc.title}</span>
                        </span>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(doc.id)}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(doc.id) ? prev.filter((x) => x !== doc.id) : [...prev, doc.id]
                            )
                          }
                          className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary shrink-0"
                        />
                      </label>
                    </li>
                  ))
                )}
              </ul>
              </div>

              <div className="mt-gutter-sm border-t border-light-outline-variant flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="shrink-0 px-gutter-md pt-gutter-md pb-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span className="font-label text-label-sm text-light-on-surface-variant">Chats</span>
                  <button
                    type="button"
                    onClick={() => void handleNewSession()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change ease-state-change"
                  >
                    <span className="material-symbols-outlined text-body-md" aria-hidden="true">add</span>
                    <span>Nouveau chat</span>
                  </button>
                </div>

                <ul className="flex-1 min-h-0 overflow-y-auto workspace-scroll px-gutter-sm py-gutter-xs flex flex-col gap-0.5" aria-label="Historique des chats">
                  {sessions.length > 0 ? (
                    sessions.map((s) => (
                      <li key={s.id} className="group flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void selectSession(s)}
                          className={`flex-1 min-w-0 flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-sm transition-colors duration-state-change ease-state-change ${
                            s.id === sessionId
                              ? "bg-light-surface-container text-light-on-surface"
                              : "text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface"
                          }`}
                        >
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">{s.title}</span>
                        </button>
                        {sessions.length > 1 && (
                          <button
                            type="button"
                            aria-label="Supprimer le chat"
                            onClick={() => void handleDeleteSession(s.id)}
                            className="opacity-0 group-hover:opacity-100 p-1 rounded-sm text-light-on-surface-variant hover:text-light-error transition-opacity"
                          >
                            <span className="material-symbols-outlined text-[16px]">close</span>
                          </button>
                        )}
                      </li>
                    ))
                  ) : (
                    <>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-sm bg-light-surface-container text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Salut</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Complexité des arbres AVL</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Correction TD - Graphes orientés</span>
                        </button>
                      </li>
                    </>
                  )}
                </ul>
              </div>
            </div>

            <div className="shrink-0 px-gutter-md py-gutter-sm border-t soft-divider-t flex items-center justify-between">
              <button
                type="button"
                onClick={() => openSettings("general")}
                className="inline-flex items-center gap-gutter-xs px-gutter-sm py-1.5 rounded-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              >
                <span className="material-symbols-outlined text-body-lg" aria-hidden="true">settings</span>
                <span className="font-label text-label-sm">Paramètres</span>
              </button>
            </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* 2. Center Main Chat Pane */}
        <main className="flex-1 min-w-0 min-h-0 overflow-hidden bg-light-surface-container-lowest/85 backdrop-blur-sm rounded-2xl border border-light-outline-variant/50 shadow-[0_8px_28px_-14px_rgba(59,82,73,0.16)] flex flex-col">
          <div className="shrink-0 px-gutter-lg pt-gutter-md pb-gutter-sm flex items-center justify-between gap-gutter-md">
            {editingTitle ? (
              <input
                autoFocus
                type="text"
                value={chatTitle}
                onChange={(e) => setChatTitle(e.target.value)}
                onBlur={() => void commitTitleRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape") {
                    void commitTitleRename();
                  }
                }}
                className="px-2.5 py-1 rounded-sm soft-field bg-light-surface-container-lowest border-light-primary font-label text-label-lg text-light-on-surface focus:ring-0 focus:outline-none min-w-[260px]"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingTitle(true)}
                title="Cliquer pour modifier le titre"
                className="inline-flex items-center gap-gutter-xs px-2 py-1 -ml-2 rounded-sm text-light-on-surface hover:bg-light-surface-container hover:text-light-primary transition-colors duration-state-change ease-state-change"
              >
                <span className="font-label text-label-lg">{chatTitle}</span>
                <span className="material-symbols-outlined text-[16px] text-light-on-surface-variant" aria-hidden="true">edit</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen((value) => !value)}
              aria-label={searchOpen ? "Fermer la recherche dans la conversation" : "Rechercher dans la conversation"}
              aria-pressed={searchOpen}
              className={`inline-flex items-center justify-center w-8 h-8 rounded-sm border transition-colors ${
                searchOpen
                  ? "border-light-primary/40 bg-light-primary/10 text-light-primary"
                  : "border-transparent text-light-on-surface-variant hover:border-light-outline-variant/50 hover:bg-light-surface-container hover:text-light-on-surface"
              }`}
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">search</span>
            </button>
          </div>

          {searchOpen && (
            <div className="px-gutter-lg pb-gutter-sm">
              <ConversationSearch
                className="max-w-md"
                query={searchQuery}
                hits={searchHits}
                activeIndex={
                  searchHits.length > 0
                    ? Math.min(activeSearchIndex, searchHits.length - 1)
                    : 0
                }
                onQueryChange={(value) => {
                  setSearchQuery(value);
                  setActiveSearchIndex(0);
                }}
                onStep={stepSearch}
              />
            </div>
          )}

          {isEmptyConversation ? (
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center px-gutter-lg py-gutter-xl">
              <div className="w-full max-w-2xl flex flex-col items-center">
                <EmptyState className="w-full max-w-2xl">
                  <EmptyStateGreeting>
                    {activeDoc
                      ? `Que voulez-vous comprendre dans « ${activeDoc.title} » ?`
                      : "Que voulez-vous explorer aujourd’hui ?"}
                  </EmptyStateGreeting>
                  <p className="font-body text-body-md text-light-on-surface-variant text-center max-w-md text-pretty">
                    Posez une question sur vos sources, ou choisissez une piste ci-dessous.
                  </p>
                  <EmptyStateSuggestions>
                    {CHAT_SUGGESTIONS.map((suggestion, index) => (
                      <EmptyStateSuggestion
                        key={suggestion}
                        index={index}
                        onClick={() => setQuestion(suggestion)}
                      >
                        {suggestion}
                      </EmptyStateSuggestion>
                    ))}
                  </EmptyStateSuggestions>
                  {chatError && (
                    <ErrorState
                      title={chatError.title}
                      detail={chatError.detail}
                      retrying={isRetrying && busy}
                      onRetry={retryLastTurn}
                    />
                  )}
                  <div className="w-full mt-gutter-sm">{composer}</div>
                </EmptyState>
              </div>
            </div>
          ) : (
            <>
              <ChatViewport
                messages={displayMessages}
                loading={busy}
                livePair={livePair}
                documentTitle={activeDoc?.title ?? "Document"}
                onOpen={(pageNo, documentId, chunkId) =>
                  chunkId
                    ? void openCitationPanel(chunkId, pageNo, documentId)
                    : void openPagePreview(pageNo, documentId)
                }
                error={chatError}
                retrying={isRetrying && busy}
                onRetry={retryLastTurn}
                searchQuery={searchOpen ? searchQuery.trim() : undefined}
                activeSearchMessageId={activeSearchMessageId}
                mapEntries={mapEntries}
                footer={feedbackFooter}
              />

              {/* Bottom Question Composer (PromptInputBox) */}
              <div className="shrink-0 px-gutter-xl pb-gutter-md pt-gutter-sm max-w-3xl w-full mx-auto relative">
                {composer}
              </div>
            </>
          )}
        </main>

        {/* 3. Right Panel: Studio & Visual Preview */}
        {rightOpen && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Redimensionner le panneau Studio"
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizingRight(true);
              const startX = e.clientX;
              const startWidth = rightWidth;
              const onMouseMove = (moveEvent: MouseEvent) => {
                const maxW = Math.min(760, Math.floor(window.innerWidth * 0.58));
                const next = Math.max(384, Math.min(maxW, startWidth + (startX - moveEvent.clientX)));
                setRightWidth(next);
              };
              const onMouseUp = () => {
                setIsResizingRight(false);
                window.removeEventListener("mousemove", onMouseMove);
                window.removeEventListener("mouseup", onMouseUp);
              };
              window.addEventListener("mousemove", onMouseMove);
              window.addEventListener("mouseup", onMouseUp);
            }}
            className="shrink-0 w-1.5 -mx-0.5 cursor-col-resize flex items-center justify-center group z-20 select-none"
          >
            <div
              className={`w-0.5 h-12 rounded-full transition-colors ${
                isResizingRight
                  ? "bg-light-primary"
                  : "bg-transparent group-hover:bg-light-primary/50"
              }`}
            />
          </div>
        )}
        <AnimatePresence initial={false}>
          {rightOpen && (
            <motion.aside
              key="right-sidebar"
              initial={{ width: 0, opacity: 0, x: 16 }}
              animate={{ width: rightWidth, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: 16 }}
              transition={{ duration: isResizingRight ? 0 : 0.22, ease: [0.2, 0, 0, 1] }}
              aria-label="Studio et aperçu des sources"
              className="shrink-0 h-full min-h-0 overflow-hidden bg-light-surface-container-low/55 backdrop-blur-sm rounded-xl flex flex-col"
            >
              {previewPage ? (
                <div className="flex-1 min-h-0 flex flex-col justify-between overflow-hidden">
                  <div className="flex flex-col flex-1 min-h-0">
                    <div className="px-gutter-md py-gutter-sm border-b soft-divider-b flex items-center justify-between gap-gutter-sm">
                      <h2 className="font-headline text-title-md text-light-on-surface truncate">Aperçu de la page citée</h2>
                      <button
                        type="button"
                        onClick={() => setPreviewPage(null)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-light-outline-variant bg-light-surface-container-lowest text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change shrink-0"
                      >
                        <span className="material-symbols-outlined text-[15px]">arrow_back</span>
                        <span>Retour</span>
                      </button>
                    </div>
                    <div className="px-gutter-md py-gutter-xs border-b soft-divider-b flex items-center justify-between gap-gutter-sm">
                      <div className="min-w-0 flex flex-col">
                        <span className="font-label text-label-sm text-light-on-surface truncate">
                          {activeDoc?.title ?? "Structures_Arbres_Graphes.pdf"}
                        </span>
                        <span className="font-mono text-mono-xs text-light-on-surface-variant">
                          Page {previewPage.pageNo}
                        </span>
                      </div>
                    </div>
                    <div className="p-gutter-md overflow-y-auto flex-1">
                      {previewPage.src ? (
                        <img src={previewPage.src} alt={`Page ${previewPage.pageNo}`} className="w-full rounded-sm border border-light-outline-variant" />
                      ) : (
                        <div className="p-gutter-lg rounded-sm bg-light-surface-container-lowest border border-light-outline-variant text-center text-body-md text-light-on-surface-variant">
                          Aperçu PDF de la page {previewPage.pageNo} (disponible dans l’application Tauri avec Pdfium).
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : activeArtifactId !== null && artifacts.some((a) => a.id === activeArtifactId) ? (
                (() => {
                  const openArtifact = artifacts.find((a) => a.id === activeArtifactId)!;
                  return (
                    <motion.div
                      key={`artifact-${openArtifact.id}`}
                      initial={{ opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                      className="flex-1 min-h-0 flex flex-col overflow-hidden"
                    >
                      <div className="shrink-0 px-gutter-md py-gutter-sm border-b soft-divider-b flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {artifactIsRunning(openArtifact.status) && (
                            <Loader variant="circular" size="sm" className="shrink-0" />
                          )}
                          <h2 className="font-headline text-title-md text-light-on-surface truncate">
                            {artifactIsRunning(openArtifact.status)
                              ? artifactKindLabel(openArtifact.format)
                              : `${openArtifact.title}${openArtifact.generation > 1 ? ` · v${openArtifact.generation}` : ""}`}
                          </h2>
                        </div>
                        <button
                          type="button"
                          aria-label="Fermer l’artefact"
                          onClick={() => setActiveArtifactId(null)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors shrink-0"
                        >
                          <span className="material-symbols-outlined text-[18px]">close</span>
                        </button>
                      </div>

                      <div className="flex-1 min-h-0 overflow-y-auto workspace-scroll p-gutter-md flex flex-col gap-3">
                        {openArtifact.status === "failed" && openArtifact.errorMessage && (
                          <p className="text-label-sm text-light-error">{openArtifact.errorMessage}</p>
                        )}
                        {artifactIsRunning(openArtifact.status) && (
                          <div className="flex-1 flex flex-col items-center justify-center gap-3 py-gutter-xl text-center">
                            <Loader variant="circular" size="lg" />
                            <p className="font-label text-label-sm text-light-on-surface-variant">
                              {artifactKindLabel(openArtifact.format)} en cours
                            </p>
                          </div>
                        )}
                        {openArtifact.status === "ready" && (
                          openArtifact.format === "summary" ? (
                            <MarkdownNoteView title={openArtifact.title} content={openArtifact.content} />
                          ) : (
                            <StudioArtifactView
                              kind={
                                openArtifact.format === "flashcards"
                                  ? "flashcards"
                                  : openArtifact.format === "quiz"
                                    ? "quiz"
                                    : "note"
                              }
                              content={openArtifact.content}
                              onJumpPage={(p) => void openPagePreview(p)}
                            />
                          )
                        )}
                      </div>

                      <div className="shrink-0 px-gutter-md py-gutter-sm border-t soft-divider-t flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {openArtifact.files.some((f) => f.role === "primary") && (
                            <button
                              type="button"
                              onClick={() => void downloadArtifact(openArtifact.id, "primary")}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm"
                            >
                              <span className="material-symbols-outlined text-[14px]">download</span>
                              Télécharger
                            </button>
                          )}
                          {(openArtifact.status === "pending" || openArtifact.status === "processing") ? (
                            <button
                              type="button"
                              onClick={() => void cancelArtifact(openArtifact.id)}
                              className="px-2.5 py-1 rounded-full border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                            >
                              Annuler
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void regenerateArtifact(openArtifact.id)}
                              className="px-2.5 py-1 rounded-full border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                            >
                              Régénérer
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label="Supprimer l’artefact"
                          onClick={() => {
                            setActiveArtifactId(null);
                            void deleteArtifact(openArtifact.id);
                          }}
                          className="text-light-on-surface-variant hover:text-light-error transition-colors"
                        >
                          <span className="material-symbols-outlined text-[16px]">delete</span>
                        </button>
                      </div>
                    </motion.div>
                  );
                })()
              ) : activeNoteId !== null && notes.some((n) => n.id === activeNoteId) ? (
                (() => {
                  const openNote = notes.find((n) => n.id === activeNoteId)!;
                  return (
                    <motion.div
                      key={`note-${openNote.id}`}
                      initial={{ opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                      className="flex-1 min-h-0 flex flex-col overflow-hidden"
                    >
                      <div className="shrink-0 px-gutter-md py-gutter-sm border-b soft-divider-b flex items-center justify-between gap-2">
                        <h2 className="font-headline text-title-md text-light-on-surface truncate">{openNote.title}</h2>
                        <button
                          type="button"
                          aria-label="Fermer la note"
                          onClick={() => setActiveNoteId(null)}
                          className="w-8 h-8 rounded-full flex items-center justify-center text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors shrink-0"
                        >
                          <span className="material-symbols-outlined text-[18px]">close</span>
                        </button>
                      </div>
                      <div className="flex-1 min-h-0 overflow-y-auto workspace-scroll px-gutter-md py-gutter-lg">
                        <MarkdownNoteView content={openNote.content} />
                      </div>
                      <div className="shrink-0 px-gutter-md py-gutter-sm border-t soft-divider-t flex justify-end">
                        <button
                          type="button"
                          aria-label="Supprimer la note"
                          onClick={() => {
                            setActiveNoteId(null);
                            void handleDeleteNote(openNote.id);
                          }}
                          className="text-light-on-surface-variant hover:text-light-error transition-colors"
                        >
                          <span className="material-symbols-outlined text-[16px]">delete</span>
                        </button>
                      </div>
                    </motion.div>
                  );
                })()
              ) : (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {/* Studio : en-tête et outils, fixés en haut (pas de scroll propre) */}
                  <div className="shrink-0">
                    <div className="px-gutter-md pt-gutter-md pb-gutter-sm">
                      <h2 className="font-headline text-title-md text-light-on-surface">Studio</h2>
                    </div>

                  <div className="px-gutter-md grid grid-cols-3 gap-gutter-sm">
                    {studioTiles.map((tile) => (
                      <button
                        key={tile.label}
                        type="button"
                        onClick={() => {
                          if (!tile.configured) {
                            setStudioAlert({ label: tile.label, tab: "studio" });
                            return;
                          }
                          setStudioAlert(null);
                          setStudioPrompt("");
                          setStudioComposer(tile.format);
                        }}
                        title={tile.format.unavailableReason ?? tile.label}
                        aria-disabled={!tile.configured || undefined}
                        style={!tile.configured ? { opacity: 0.65 } : undefined}
                        className="relative flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-sm soft-field bg-light-surface-container-lowest hover:bg-[#E7EDE9] dark:hover:bg-[#31403A] hover:border-light-primary/35 transition-colors duration-state-change ease-state-change"
                      >
                        {!tile.configured && (
                          <span className="px-1.5 py-0.5 rounded-full bg-light-surface-container text-[9px] font-label text-light-on-surface-variant leading-none">
                            Bientôt
                          </span>
                        )}
                        <span className="material-symbols-outlined text-body-lg text-light-on-surface" aria-hidden="true">{tile.icon}</span>
                        <span className="font-label text-label-sm text-light-on-surface">{tile.label}</span>
                      </button>
                    ))}
                  </div>

                  <AnimatePresence>
                    {studioAlert && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        className="mx-gutter-md mt-gutter-sm p-2.5 rounded-sm soft-field bg-light-surface-container-lowest flex items-center justify-between gap-2"
                      >
                        <span className="font-body text-label-sm text-light-on-surface-variant">
                          « {studioAlert.label} » sera bientôt disponible (configuration locale requise).
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const targetTab = studioAlert.tab;
                            setStudioAlert(null);
                            openSettings(targetTab);
                          }}
                          className="px-2.5 py-1 rounded-full bg-light-primary text-light-on-primary font-label text-mono-xs shrink-0"
                        >
                          Configurer
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {studioToast && (
                    <div className="mx-gutter-md mt-gutter-sm px-3 py-2 rounded-sm soft-field bg-light-primary text-light-on-primary font-label text-label-sm text-center">
                      {studioToast}
                    </div>
                  )}
                  </div>
                  {/* Fermeture du conteneur Studio shrink-0 */}

                  {/* Artefacts : propre barre de défilement indépendante */}
                  <div className="flex-1 min-h-0 workspace-scroll overflow-y-auto px-gutter-md pb-gutter-md flex flex-col">
                    <div className="mt-gutter-lg pt-gutter-md border-t border-dashed border-light-outline-variant pb-1">
                      <h3 className="font-label text-label-lg text-light-on-surface">Artefacts</h3>
                    </div>

                  {artifacts.length > 0 && (
                    <div className="flex flex-col">
                      {artifacts.map((artifact) => {
                        const running = artifactIsRunning(artifact.status);
                        const caption = artifactRowCaption(artifact.status);
                        const title = running
                          ? artifactKindLabel(artifact.format)
                          : `${artifact.title}${artifact.generation > 1 ? ` · v${artifact.generation}` : ""}`;
                        return (
                          <div
                            key={artifact.id}
                            onClick={() => {
                              setActiveNoteId(null);
                              setActiveArtifactId(artifact.id);
                            }}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setActiveNoteId(null);
                                setActiveArtifactId(artifact.id);
                              }
                            }}
                            className="group flex items-center gap-2.5 py-2.5 border-b border-light-outline-variant/35 last:border-b-0 cursor-pointer hover:bg-light-surface-container/70 -mx-1 px-1 rounded-sm transition-colors"
                          >
                            <span className="w-5 h-5 shrink-0 flex items-center justify-center" aria-hidden="true">
                              {running ? (
                                <Loader variant="circular" size="sm" />
                              ) : (
                                <span className="material-symbols-outlined text-[18px] text-light-on-surface-variant">
                                  {studioFormatIcons[artifact.format] ?? "description"}
                                </span>
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              {running ? (
                                <span className="font-label text-label-sm text-light-on-surface-variant">En cours</span>
                              ) : (
                                <span className="font-label text-label-sm text-light-on-surface truncate block">
                                  {title}
                                </span>
                              )}
                              {caption && (
                                <span className={`font-mono text-mono-xs ${artifact.status === "failed" ? "text-light-error" : "text-light-on-surface-variant"}`}>
                                  {caption}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center shrink-0" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                aria-label="Supprimer l’artefact"
                                onClick={() => void deleteArtifact(artifact.id)}
                                className="p-1 opacity-0 group-hover:opacity-100 text-light-on-surface-variant hover:text-light-error transition-opacity"
                              >
                                <span className="material-symbols-outlined text-[16px]">delete</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {notes.length > 0 && (
                    <div className="flex flex-col">
                      {notes.map((n) => (
                        <div
                          key={`note-row-${n.id}`}
                          onClick={() => {
                            setActiveArtifactId(null);
                            setActiveNoteId(n.id);
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setActiveArtifactId(null);
                              setActiveNoteId(n.id);
                            }
                          }}
                          className="group flex items-center gap-2.5 py-2.5 border-b border-light-outline-variant/35 last:border-b-0 cursor-pointer hover:bg-light-surface-container/70 -mx-1 px-1 rounded-sm transition-colors"
                        >
                          <span className="w-5 h-5 shrink-0 flex items-center justify-center" aria-hidden="true">
                            <span className="material-symbols-outlined text-[18px] text-light-on-surface-variant">
                              sticky_note_2
                            </span>
                          </span>
                          <span className="font-label text-label-sm text-light-on-surface truncate flex-1 min-w-0">
                            {n.title}
                          </span>
                          <div className="flex items-center shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              aria-label="Supprimer la note"
                              onClick={() => void handleDeleteNote(n.id)}
                              className="p-1 opacity-0 group-hover:opacity-100 text-light-on-surface-variant hover:text-light-error transition-opacity"
                            >
                              <span className="material-symbols-outlined text-[16px]">delete</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {artifacts.length === 0 && notes.length === 0 && (
                    <div className="py-gutter-xl flex flex-col items-center text-center gap-gutter-sm">
                      <div className="w-9 h-9 rounded-sm bg-light-surface-container flex items-center justify-center text-light-on-surface-variant">
                        <span className="material-symbols-outlined text-body-lg" aria-hidden="true">article</span>
                      </div>
                      <p className="font-label text-label-sm text-light-on-surface">Aucun artefact généré pour l’instant</p>
                      <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                        Les artefacts générés dans Studio apparaîtront ici.
                      </p>
                    </div>
                  )}
                    </div>
                </div>
              )}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {/* Panneau de citation : texte du chunk cité + ouverture de la page */}
      <AnimatePresence>
        {citationPanel && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-lg rounded-sm setup-panel p-gutter-lg flex flex-col gap-gutter-md max-h-[80vh]"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">
                  Passage cité · page {citationPanel.pageNo}
                </h2>
                <button
                  type="button"
                  aria-label="Fermer le panneau de citation"
                  onClick={() => setCitationPanel(null)}
                  className="text-light-on-surface-variant hover:text-light-on-surface"
                >
                  <span className="material-symbols-outlined text-body-lg">close</span>
                </button>
              </div>
              <div className="overflow-y-auto rounded-sm border-2 border-light-primary bg-light-surface-container-low p-gutter-md">
                <p className="font-body text-body-md text-light-on-surface whitespace-pre-wrap">
                  {citationPanel.text ?? "Chargement du passage…"}
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCitationPanel(null)}
                  className="px-4 py-1.5 rounded-full border border-light-outline-variant text-label-sm text-light-on-surface hover:bg-light-surface-container"
                >
                  Fermer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const panel = citationPanel;
                    setCitationPanel(null);
                    void openPagePreview(panel.pageNo, panel.documentId);
                  }}
                  className="px-4 py-1.5 rounded-full bg-light-primary text-light-on-primary text-label-sm hover:bg-light-primary-container"
                >
                  Ouvrir la page {citationPanel.pageNo}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modale Nouvelle Note */}
      <AnimatePresence>
        {noteModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-2xl rounded-2xl setup-panel p-7 flex flex-col gap-5"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-[20px] font-semibold text-light-on-surface">Créer une note</h2>
                <button type="button" onClick={() => setNoteModalOpen(false)} className="text-light-on-surface-variant hover:text-light-on-surface">
                  <span className="material-symbols-outlined text-[20px]">close</span>
                </button>
              </div>
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Titre de la note"
                className="w-full px-3.5 py-2.5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant font-body text-[15px] text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
              />
              <textarea
                rows={7}
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Notez une définition, un résumé ou un point clé…"
                className="w-full px-3.5 py-2.5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant font-body text-[15px] leading-relaxed text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none resize-none"
              />
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setNoteModalOpen(false)}
                  className="px-5 py-2 rounded-full border border-light-outline-variant text-[14px] font-label text-light-on-surface hover:bg-light-surface-container"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={!noteBody.trim()}
                  onClick={() => void handleCreateNote()}
                  className="px-5 py-2 rounded-full bg-light-primary text-light-on-primary text-[14px] font-label disabled:opacity-50"
                >
                  Enregistrer
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modale Compositeur Studio */}
      <AnimatePresence>
        {studioComposer && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-2xl rounded-2xl setup-panel p-7 flex flex-col gap-5"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-[20px] font-semibold text-light-on-surface">
                  {studioComposer.label}
                </h2>
                <button
                  type="button"
                  aria-label="Fermer le compositeur Studio"
                  onClick={() => setStudioComposer(null)}
                  className="text-light-on-surface-variant hover:text-light-on-surface"
                >
                  <span className="material-symbols-outlined text-[20px]">close</span>
                </button>
              </div>

              <div>
                <p className="font-label text-[14px] font-medium text-light-on-surface mb-2">
                  Sources ({selectedIds.length} sélectionnée{selectedIds.length > 1 ? "s" : ""})
                </p>
                <div className="flex flex-col gap-2 max-h-48 overflow-y-auto workspace-scroll pr-1">
                  {documents.map((doc) => (
                    <label key={doc.id} className="flex items-center gap-2.5 text-[15px] text-light-on-surface cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(doc.id)}
                        onChange={() =>
                          setSelectedIds((prev) =>
                            prev.includes(doc.id) ? prev.filter((x) => x !== doc.id) : [...prev, doc.id]
                          )
                        }
                        className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary"
                      />
                      <span className="truncate">{doc.title}</span>
                    </label>
                  ))}
                </div>
              </div>

              {studioComposer.key === "quiz" && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block font-label text-[14px] font-medium text-light-on-surface mb-1.5">
                      Niveau
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {(["Facile", "Intermédiaire", "Difficile"] as const).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => setQuizLevel(lvl)}
                          className={`px-3 py-1 rounded-full font-label text-[13px] border transition-colors ${
                            quizLevel === lvl
                              ? "bg-light-primary text-light-on-primary border-light-primary"
                              : "bg-light-surface-container-lowest text-light-on-surface-variant border-light-outline-variant"
                          }`}
                        >
                          {lvl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block font-label text-[14px] font-medium text-light-on-surface mb-1.5">
                      Nombre de questions
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {[5, 10, 15].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setQuizCount(n)}
                          className={`px-3 py-1 rounded-full font-mono text-[13px] border transition-colors ${
                            quizCount === n
                              ? "bg-light-primary text-light-on-primary border-light-primary"
                              : "bg-light-surface-container-lowest text-light-on-surface-variant border-light-outline-variant"
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <input
                type="text"
                value={studioPrompt}
                onChange={(e) => setStudioPrompt(e.target.value)}
                placeholder="Précision optionnelle (ex. insister sur les définitions)"
                className="w-full px-3.5 py-2.5 rounded-xl bg-light-surface-container-lowest border border-light-outline-variant font-body text-[15px] text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
              />

              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setStudioComposer(null)}
                  className="px-5 py-2 rounded-full border border-light-outline-variant text-[14px] font-label text-light-on-surface hover:bg-light-surface-container"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={selectedIds.length === 0 || studioLoading}
                  onClick={() => void createStudioJob()}
                  className="inline-flex items-center justify-center gap-1.5 px-5 py-2 rounded-full bg-light-primary text-light-on-primary font-label text-[14px] disabled:opacity-50 hover:bg-light-primary-container transition-colors"
                >
                  {studioLoading ? (
                    <Loader variant="classic" size="sm" className="[&_div]:bg-white" />
                  ) : (
                    <span className="material-symbols-outlined text-body-md">auto_awesome</span>
                  )}
                  {studioLoading ? "Mise en file…" : "Générer"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default App;
