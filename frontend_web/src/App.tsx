import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import "./App.css";

type View = "library" | "workspace";
type Layout = "grid" | "list";
type LibraryDocument = { id: number; title: string; pageCount: number };
type Citation = { chunkId: number; pageNo: number; rank: number; score: number };
type Message = {
  id: number;
  sessionId: number;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  citations: Citation[];
};
type Session = {
  id: number;
  documentId: number | null;
  title: string;
  createdAt: number;
  updatedAt: number;
};
type NoteItem = {
  id: number;
  documentId: number | null;
  kind: "note" | "quiz" | "report" | "mindmap";
  title: string;
  content: string;
  createdAt: number;
};

type IconName =
  | "add" | "arrowBack" | "book" | "close" | "dots" | "grid" | "list"
  | "search" | "settings" | "sort" | "upload" | "pdf" | "send" | "note";

const demoNotebooks = [
  ["Algorithmique et Structures L2", "18 juil. 2026 · 3 sources", "book"],
  ["Réseaux et Routage Statique", "02 juil. 2026 · 2 sources", "book"],
  ["Bases de Données Relationnelles", "21 juin 2026 · 4 sources", "book"],
  ["Développement Web Moderne", "14 mai 2026 · 6 sources", "book"],
  ["Programmation Orientée Objet", "07 mai 2026 · 2 sources", "book"],
  ["Mathématiques Discrètes", "29 avr. 2026 · 4 sources", "book"],
  ["Architecture des Ordinateurs", "24 avr. 2026 · 5 sources", "book"],
  ["Systèmes d’Exploitation Linux", "07 mars 2026 · 3 sources", "book"],
] as const;

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  const paths: Record<IconName, ReactNode> = {
    add: <><path d="M12 5v14M5 12h14" /></>,
    arrowBack: <><path d="M19 12H5M11 18l-6-6 6-6" /></>,
    book: <><path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h4.5v17H7a2.5 2.5 0 0 0-2.5 2.5z" /><path d="M19.5 5.5A2.5 2.5 0 0 0 17 3h-5.5v17H17a2.5 2.5 0 0 1 2.5 2.5zM7.5 7h2M7.5 11h2M14.5 7h2M14.5 11h2" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    dots: <><path d="M12 5.2h.01M12 12h.01M12 18.8h.01" strokeWidth="3.2" /></>,
    grid: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
    list: <><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" strokeWidth="2.7" /></>,
    search: <><circle cx="10.8" cy="10.8" r="5.8" /><path d="m16 16 4 4" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.05 2.05-.06-.06A1.7 1.7 0 0 0 15.8 18.6a1.7 1.7 0 0 0-1 1.55v.09h-2.9v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06-2.05-2.05.06-.06A1.7 1.7 0 0 0 7.3 15a1.7 1.7 0 0 0-1.55-1H5.7v-2.9h.09A1.7 1.7 0 0 0 7.3 10a1.7 1.7 0 0 0-.34-1.88L6.9 8.06 8.95 6l.06.06A1.7 1.7 0 0 0 10.9 6.4a1.7 1.7 0 0 0 1-1.55v-.09h2.9v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06 2.05 2.05-.06.06A1.7 1.7 0 0 0 19.4 10a1.7 1.7 0 0 0 1.55 1h.09V14h-.09a1.7 1.7 0 0 0-1.55 1Z" /></>,
    sort: <><path d="M8 6h12M4 6h.01M4 12h.01M4 18h.01M8 12h8M8 18h4" strokeWidth="2.4" /></>,
    upload: <><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></>,
    pdf: <><path d="M7 3h7l4 4v14H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path d="M14 3v5h5M8 16h8M8 12h3" /></>,
    send: <><path d="m21 3-7.5 18-2.8-7.7L3 10.5 21 3Z" /><path d="m10.7 13.3 4.4-4.4" /></>,
    note: <><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5" /></>,
  };
  return <svg {...common}>{paths[name]}</svg>;
}

function App() {
  const [view, setView] = useState<View>("library");
  const [layout, setLayout] = useState<Layout>("grid");
  const [filter, setFilter] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [activeDoc, setActiveDoc] = useState<LibraryDocument | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [chatModel, setChatModel] = useState<string>(
    () => window.localStorage.getItem("lectio_chat_model") || "qwen2.5:3b"
  );

  const updateChatModel = (model: string) => {
    setChatModel(model);
    window.localStorage.setItem("lectio_chat_model", model);
  };

  const refreshDocuments = () => {
    if (!isTauri()) return;
    void invoke<LibraryDocument[]>("list_library_documents")
      .then(setDocuments)
      .catch((err) => setStatusError(String(err)));
  };

  useEffect(() => {
    refreshDocuments();
  }, []);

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
      const doc = await invoke<LibraryDocument>("import_pdf", { path: selected });
      refreshDocuments();
      setActiveDoc(doc);
      setView("workspace");
    } catch (err) {
      setStatusError(String(err));
    }
  };

  const items = useMemo(() => {
    const source = documents.length > 0
      ? documents.map((document) => ({
          id: document.id,
          title: document.title,
          caption: `${document.pageCount} pages · document local`,
          icon: "pdf" as const,
          doc: document,
        }))
      : demoNotebooks.map(([title, caption, icon], idx) => ({
          id: -(idx + 1),
          title,
          caption,
          icon,
          doc: null as LibraryDocument | null,
        }));
    return source.filter((item) => item.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  }, [documents, filter]);

  return (
    <div className="lectio-app">
      {statusError && (
        <div role="alert" style={{ padding: "8px 16px", background: "#fee2e2", color: "#991b1b", fontSize: "0.9rem" }}>
          {statusError}
        </div>
      )}
      {view === "library" ? (
        <LibraryScreen
          filter={filter}
          items={items}
          layout={layout}
          setFilter={setFilter}
          setLayout={setLayout}
          openSettings={() => setSettingsOpen(true)}
          onNewNotebook={() => void handleImportPdf()}
          openDocument={(doc) => {
            setActiveDoc(doc);
            setView("workspace");
          }}
        />
      ) : (
        <WorkspaceScreen
          activeDoc={activeDoc}
          documents={documents}
          chatModel={chatModel}
          onImportPdf={() => void handleImportPdf()}
          goHome={() => {
            refreshDocuments();
            setView("library");
          }}
          openSettings={() => setSettingsOpen(true)}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          chatModel={chatModel}
          setChatModel={updateChatModel}
          close={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

type LibraryItem = {
  id: number;
  title: string;
  caption: string;
  icon: "book" | "pdf";
  doc: LibraryDocument | null;
};

function LibraryScreen({
  filter,
  items,
  layout,
  setFilter,
  setLayout,
  openSettings,
  onNewNotebook,
  openDocument,
}: {
  filter: string;
  items: LibraryItem[];
  layout: Layout;
  setFilter: (value: string) => void;
  setLayout: (value: Layout) => void;
  openSettings: () => void;
  onNewNotebook: () => void;
  openDocument: (doc: LibraryDocument | null) => void;
}) {
  return (
    <>
      <header className="home-topbar">
        <div className="home-brand"><Icon name="book" size={27} /><span>Lectio</span></div>
        <div className="home-actions">
          <label className="notebook-search">
            <Icon name="search" size={17} />
            <input
              aria-label="Rechercher des notebooks"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Rechercher des notebooks"
              type="search"
            />
          </label>
          <div className="view-toggle" aria-label="Mode d’affichage">
            <button aria-label="Affichage en mosaïque" className={layout === "grid" ? "active" : ""} onClick={() => setLayout("grid")} type="button"><Icon name="grid" size={17} /></button>
            <button aria-label="Affichage en liste" className={layout === "list" ? "active" : ""} onClick={() => setLayout("list")} type="button"><Icon name="list" size={17} /></button>
          </div>
          <button className="icon-button" aria-label="Paramètres" onClick={openSettings} type="button"><Icon name="settings" size={20} /></button>
        </div>
      </header>
      <main className="notebooks-main">
        <div className="section-bar">
          <div className="section-title">
            <h1>Mes notebooks</h1>
            <button className="icon-button" aria-label="Trier les notebooks" type="button"><Icon name="sort" size={18} /></button>
          </div>
          <button className="new-notebook" onClick={onNewNotebook} type="button"><Icon name="add" size={19} /> Nouveau notebook</button>
        </div>
        <div className={`notebook-collection ${layout}`}>
          {items.map((item) => (
            <article
              className="notebook-card"
              key={item.id}
              onClick={() => openDocument(item.doc)}
              tabIndex={0}
              role="button"
              onKeyDown={(event) => {
                if (event.key === "Enter") openDocument(item.doc);
              }}
            >
              <div className="card-top">
                <div className="notebook-symbol"><Icon name={item.icon} size={20} /></div>
                <button className="icon-button card-menu" aria-label={`Options de ${item.title}`} onClick={(event) => event.stopPropagation()} type="button"><Icon name="dots" size={19} /></button>
              </div>
              <div><h2>{item.title}</h2><p>{item.caption}</p></div>
            </article>
          ))}
        </div>
        {items.length === 0 && <p className="empty-filter">Aucun notebook ne correspond à cette recherche.</p>}
      </main>
    </>
  );
}

function WorkspaceScreen({
  activeDoc,
  documents,
  chatModel,
  onImportPdf,
  goHome,
  openSettings,
}: {
  activeDoc: LibraryDocument | null;
  documents: LibraryDocument[];
  chatModel: string;
  onImportPdf: () => void;
  goHome: () => void;
  openSettings: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [loading, setLoading] = useState(false);
  const [previewPage, setPreviewPage] = useState<{ pageNo: number; src: string } | null>(null);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [studioLoading, setStudioLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    activeDoc ? [activeDoc.id] : documents.map((d) => d.id)
  );

  useEffect(() => {
    if (activeDoc && !selectedIds.includes(activeDoc.id)) {
      setSelectedIds((prev) => [...prev, activeDoc.id]);
    }
  }, [activeDoc, selectedIds]);

  const toggleSource = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleAllSources = () => {
    if (selectedIds.length === documents.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(documents.map((d) => d.id));
    }
  };

  const refreshNotes = () => {
    if (!isTauri()) return;
    void invoke<NoteItem[]>("list_notes", {
      documentId: activeDoc ? activeDoc.id : null,
    })
      .then(setNotes)
      .catch(() => undefined);
  };

  const runStudio = async (kind: "quiz" | "report" | "mindmap") => {
    if (!isTauri() || selectedIds.length === 0 || studioLoading) return;
    setStudioLoading(true);
    try {
      await invoke<NoteItem>("generate_studio_artifact", {
        documentIds: selectedIds,
        kind,
        chatModel,
      });
      refreshNotes();
    } finally {
      setStudioLoading(false);
    }
  };

  const handleCreateNote = async () => {
    if (!isTauri()) return;
    const content = window.prompt("Contenu de votre note :");
    if (!content || !content.trim()) return;
    await invoke<NoteItem>("create_note", {
      documentId: activeDoc ? activeDoc.id : null,
      title: "Note personnelle",
      content: content.trim(),
    });
    refreshNotes();
  };

  const handleDeleteNote = async (noteId: number) => {
    if (!isTauri()) return;
    await invoke("delete_note", { noteId });
    refreshNotes();
  };

  const openPagePreview = async (pageNo: number) => {
    const targetDocId = activeDoc?.id ?? selectedIds[0];
    if (!isTauri() || !targetDocId) return;
    try {
      const src = await invoke<string>("render_document_page", {
        documentId: targetDocId,
        pageNo,
        width: 900,
      });
      setPreviewPage({ pageNo, src });
    } catch {
      // Preview remains closed if Pdfium rendering is unavailable
    }
  };

  useEffect(() => {
    if (!isTauri() || !activeDoc) {
      setSessionId(null);
      setMessages([]);
      setNotes([]);
      return;
    }

    let cancelled = false;
    async function initSession() {
      if (!activeDoc) return;
      const sessions = await invoke<Session[]>("list_sessions", { documentId: activeDoc.id });
      let current = sessions[0];
      if (!current) {
        current = await invoke<Session>("create_session", {
          documentId: activeDoc.id,
          title: `Session · ${activeDoc.title}`,
        });
      }
      if (cancelled) return;
      setSessionId(current.id);
      const history = await invoke<Message[]>("get_session_messages", { sessionId: current.id });
      if (!cancelled) setMessages(history);
      const savedNotes = await invoke<NoteItem[]>("list_notes", { documentId: activeDoc.id });
      if (!cancelled) setNotes(savedNotes);
    }

    void initSession();
    return () => {
      cancelled = true;
    };
  }, [activeDoc]);

  useEffect(() => {
    if (!isTauri() || sessionId === null) return;
    const unlistenPromise = listen<{ sessionId: number; token: string; done: boolean }>(
      "chat-stream",
      (event) => {
        if (event.payload.sessionId !== sessionId) return;
        if (event.payload.done) {
          setStreamingText("");
        } else if (event.payload.token) {
          setStreamingText((prev) => prev + event.payload.token);
        }
      }
    );
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [sessionId]);

  const handleSend = async () => {
    const trimmed = question.trim();
    if (!trimmed || !isTauri() || selectedIds.length === 0 || sessionId === null || loading) return;
    setLoading(true);
    setStreamingText("");
    setQuestion("");
    setMessages((prev) => [
      ...prev,
      { id: -Date.now(), sessionId, role: "user", content: trimmed, createdAt: Date.now(), citations: [] },
    ]);
    try {
      const assistantMsg = await invoke<Message>("ask_document", {
        sessionId,
        documentIds: selectedIds,
        question: trimmed,
        chatModel,
      });
      const history = await invoke<Message[]>("get_session_messages", { sessionId });
      setMessages(history.length > 0 ? history : [assistantMsg]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="workspace-screen">
      <header className="workspace-topbar">
        <div className="workspace-top-left">
          <button className="icon-button" aria-label="Retour aux notebooks" onClick={goHome} type="button"><Icon name="arrowBack" size={19} /></button>
          <button className="notebooks-link" onClick={goHome} type="button">Mes notebooks</button>
          {activeDoc && <span style={{ marginLeft: 12, opacity: 0.7, fontSize: "0.9rem" }}>{activeDoc.title}</span>}
        </div>
        <div className="workspace-top-right">
          <button className="icon-button" aria-label="Paramètres" onClick={openSettings} type="button"><Icon name="settings" size={19} /></button>
        </div>
      </header>
      <div className="workspace-layout">
        <aside className="sources-panel">
          <div className="sources-header"><h2>Sources</h2></div>
          <div className="source-actions">
            <button onClick={onImportPdf} type="button"><Icon name="add" size={17} />Ajouter des sources</button>
            <button onClick={() => void handleCreateNote()} type="button"><Icon name="note" size={17} />Créer une note</button>
          </div>
          <div className="sources-search">
            <input aria-label="Rechercher de nouvelles sources" placeholder="Rechercher de nouvelles sources" />
            <button className="icon-button" aria-label="Rechercher" type="button"><Icon name="search" size={18} /></button>
          </div>
          <div className="select-sources">
            <button className="icon-button" aria-label="Trier les sources" type="button"><Icon name="sort" size={17} /></button>
            <label>
              Tout sélectionner{" "}
              <input
                checked={documents.length > 0 && selectedIds.length === documents.length}
                onChange={toggleAllSources}
                type="checkbox"
              />
            </label>
          </div>
          <ul className="source-list">
            {documents.length > 0 ? (
              documents.map((doc) => (
                <li key={doc.id}>
                  <input
                    checked={selectedIds.includes(doc.id)}
                    onChange={() => toggleSource(doc.id)}
                    type="checkbox"
                  />
                  <Icon name="pdf" size={19} />
                  <span>{doc.title} ({doc.pageCount} p.)</span>
                </li>
              ))
            ) : (
              <li>
                <input defaultChecked type="checkbox" />
                <Icon name="pdf" size={19} />
                <span>Ajoutez un PDF pour commencer</span>
              </li>
            )}
          </ul>
          <div className="sources-footer">
            <button onClick={onImportPdf} type="button"><Icon name="upload" size={18} />Ajouter des sources</button>
          </div>
        </aside>

        <main className="conversation">
          {messages.length === 0 ? (
            <div className="conversation-intro">
              <div className="conversation-logo"><Icon name="book" size={30} /></div>
              <h1>Que souhaitez-vous apprendre ?</h1>
              <p>Posez une question sur vos sources. Chaque résultat reste lié à sa page d’origine.</p>
            </div>
          ) : (
            <div style={{ flex: 1, overflowY: "auto", padding: "16px 24px", display: "flex", flexDirection: "column", gap: "12px" }}>
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  style={{
                    alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "85%",
                    padding: "10px 14px",
                    borderRadius: "12px",
                    background: msg.role === "user" ? "#1e293b" : "#f1f5f9",
                    color: msg.role === "user" ? "#ffffff" : "#0f172a",
                    whiteSpace: "pre-wrap",
                    fontSize: "0.95rem",
                  }}
                >
                  <div>{msg.content}</div>
                  {msg.citations.length > 0 && (
                    <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {msg.citations.map((cit) => (
                        <button
                          key={cit.chunkId}
                          onClick={() => void openPagePreview(cit.pageNo)}
                          type="button"
                          style={{
                            fontSize: "0.75rem",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            background: "#e2e8f0",
                            color: "#334155",
                            border: "none",
                            cursor: "pointer",
                          }}
                        >
                          Page {cit.pageNo}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {loading && (
                <div
                  style={{
                    alignSelf: "flex-start",
                    maxWidth: "85%",
                    padding: "10px 14px",
                    borderRadius: "12px",
                    background: "#f1f5f9",
                    color: "#0f172a",
                    whiteSpace: "pre-wrap",
                    fontSize: "0.95rem",
                  }}
                >
                  {streamingText || "Recherche dans vos sources…"}
                </div>
              )}
            </div>
          )}

          <div className="question-composer">
            <textarea
              aria-label="Votre question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={activeDoc ? "Posez une question sur vos sources…" : "Importez d’abord un PDF pour poser une question…"}
              rows={3}
            />
            <div className="composer-bottom">
              <button className="composer-add" onClick={onImportPdf} type="button"><Icon name="add" size={18} /> Ajouter une source</button>
              <button
                className="send-button"
                aria-label="Envoyer la question"
                disabled={!question.trim() || selectedIds.length === 0 || loading}
                onClick={() => void handleSend()}
                type="button"
              >
                <Icon name="send" size={18} />
              </button>
            </div>
          </div>
        </main>

        <aside className="studio-panel">
          <div className="studio-header"><h2>Studio</h2></div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: "8px", padding: "12px" }}>
            <button disabled={selectedIds.length === 0 || studioLoading} onClick={() => void runStudio("quiz")} type="button" style={{ padding: "8px 12px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", textAlign: "left" }}>
              Quiz (QCM)
            </button>
            <button disabled={selectedIds.length === 0 || studioLoading} onClick={() => void runStudio("report")} type="button" style={{ padding: "8px 12px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", textAlign: "left" }}>
              Fiche de révision / Rapport
            </button>
            <button disabled={selectedIds.length === 0 || studioLoading} onClick={() => void runStudio("mindmap")} type="button" style={{ padding: "8px 12px", borderRadius: "8px", border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", textAlign: "left" }}>
              Carte mentale
            </button>
          </div>
          {studioLoading ? (
            <div className="studio-empty"><p>Génération locale en cours avec {chatModel}…</p></div>
          ) : notes.length > 0 ? (
            <div style={{ padding: "0 12px 16px", overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "10px" }}>
              {notes.map((note) => (
                <div key={note.id} style={{ background: "#f8fafc", padding: "10px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                    <strong style={{ fontSize: "0.9rem" }}>{note.title}</strong>
                    <button
                      aria-label="Supprimer la note"
                      className="icon-button"
                      onClick={() => void handleDeleteNote(note.id)}
                      type="button"
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                  <div style={{ whiteSpace: "pre-wrap", fontSize: "0.84rem", lineHeight: 1.5 }}>
                    {note.content}
                  </div>
                </div>
              ))}
              {loading && (
                <div
                  style={{
                    alignSelf: "flex-start",
                    maxWidth: "85%",
                    padding: "10px 14px",
                    borderRadius: "12px",
                    background: "#f1f5f9",
                    color: "#0f172a",
                    whiteSpace: "pre-wrap",
                    fontSize: "0.95rem",
                  }}
                >
                  {streamingText || "Recherche dans vos sources…"}
                </div>
              )}
            </div>
          ) : (
            <div className="studio-empty">
              <Icon name="note" size={26} />
              <h3>Créez à partir de vos sources</h3>
              <p>Quiz, fiches de révision et cartes mentales générés et sauvegardés 100 % en local.</p>
            </div>
          )}
        </aside>
      </div>
      {previewPage && (
        <div className="dialog-layer" role="presentation">
          <button className="dialog-scrim" aria-label="Fermer l'aperçu" onClick={() => setPreviewPage(null)} type="button" />
          <section aria-modal="true" className="settings-dialog" role="dialog" style={{ maxWidth: "820px", padding: "16px", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h2 style={{ margin: 0 }}>Aperçu · Page {previewPage.pageNo}</h2>
              <button className="icon-button" aria-label="Fermer l'aperçu" onClick={() => setPreviewPage(null)} type="button"><Icon name="close" size={20} /></button>
            </div>
            <div style={{ overflowY: "auto", maxHeight: "75vh", textAlign: "center" }}>
              <img alt={`Page ${previewPage.pageNo}`} src={previewPage.src} style={{ maxWidth: "100%", borderRadius: "8px" }} />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function SettingsDialog({
  chatModel,
  setChatModel,
  close,
}: {
  chatModel: string;
  setChatModel: (model: string) => void;
  close: () => void;
}) {
  const presets = [
    { id: "qwen2.5:3b", label: "Qwen 2.5 3B (Recommandé · léger)" },
    { id: "qwen2.5:7b", label: "Qwen 2.5 7B (Précis)" },
    { id: "gemma2:9b", label: "Gemma 2 9B (Avancé)" },
  ];

  return (
    <div className="dialog-layer" role="presentation">
      <button className="dialog-scrim" aria-label="Fermer les paramètres" onClick={close} type="button" />
      <section aria-modal="true" aria-labelledby="settings-title" className="settings-dialog" role="dialog">
        <aside className="settings-nav">
          <p>Paramètres</p>
          <button className="selected" type="button"><Icon name="settings" size={18} />Général</button>
          <p>Système</p>
          <button type="button"><Icon name="book" size={18} />Stockage</button>
          <p>Application</p>
          <button type="button"><Icon name="note" size={18} />À propos</button>
        </aside>
        <div className="settings-content">
          <button className="icon-button close-settings" aria-label="Fermer les paramètres" onClick={close} type="button"><Icon name="close" size={20} /></button>
          <h1 id="settings-title">Général</h1>
          <p>Réglez les préférences locales de Lectio. Aucun réglage ne quitte votre appareil.</p>
          <div className="setting-row"><div><h2>Langue de l’interface</h2><p>Français (FR)</p></div><button type="button">Français</button></div>
          <div className="setting-row"><div><h2>Aperçu automatique de la page citée</h2><p>Ouvrir la page source lorsque vous sélectionnez un extrait.</p></div><button className="dark-button" type="button">Activé</button></div>
          <div className="setting-row" style={{ flexDirection: "column", alignItems: "stretch", gap: "8px" }}>
            <div>
              <h2>Modèle IA local (Ollama)</h2>
              <p>Modèle utilisé pour la synthèse et le Studio (personnalisable).</p>
            </div>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  className={chatModel === preset.id ? "dark-button" : ""}
                  onClick={() => setChatModel(preset.id)}
                  type="button"
                >
                  {preset.label}
                </button>
              ))}
              {loading && (
                <div
                  style={{
                    alignSelf: "flex-start",
                    maxWidth: "85%",
                    padding: "10px 14px",
                    borderRadius: "12px",
                    background: "#f1f5f9",
                    color: "#0f172a",
                    whiteSpace: "pre-wrap",
                    fontSize: "0.95rem",
                  }}
                >
                  {streamingText || "Recherche dans vos sources…"}
                </div>
              )}
            </div>
            <input
              aria-label="Nom du modèle Ollama"
              value={chatModel}
              onChange={(event) => setChatModel(event.target.value)}
              placeholder="ex: qwen2.5:3b"
              style={{ padding: "8px 10px", borderRadius: "8px", border: "1px solid #cbd5e1" }}
            />
          </div>
          <div className="setting-row"><div><h2>Connexion réseau</h2><p>Lectio ne contacte aucun serveur externe.</p></div><span className="local-status">Hors ligne</span></div>
        </div>
      </section>
    </div>
  );
}

export default App;
