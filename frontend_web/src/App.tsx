import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { MessageSquareText } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SageShaderBg } from "./components/SageShaderBg";
import { StudioArtifactView } from "./components/StudioGraphics";
import { PromptInputBox, type ReasoningEffort } from "./components/ui/ai-prompt-box";
import "./App.css";

type View = "welcome" | "setup" | "library" | "workspace";
type Layout = "grid" | "list";
type LibraryDocument = { id: number; title: string; pageCount: number; icon?: string | null };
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
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>("general");
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [activeDoc, setActiveDoc] = useState<LibraryDocument | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [chatModel, setChatModel] = useState<string>(
    () => window.localStorage.getItem("lectio_chat_model") || "qwen2.5:3b"
  );
  const [username, setUsername] = useState<string>(
    () => window.localStorage.getItem("lectio_username") || ""
  );
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (window.localStorage.getItem("lectio_theme") === "dark" ? "dark" : "light")
  );
  const [capabilities, setCapabilities] = useState<{ ocrAvailable: boolean; audioStudioAvailable: boolean }>({
    ocrAvailable: false,
    audioStudioAvailable: false,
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

  const refreshDocuments = () => {
    if (!isTauri()) return;
    void invoke<LibraryDocument[]>("list_library_documents")
      .then(setDocuments)
      .catch((err) => setStatusError(String(err)));
  };

  useEffect(() => {
    refreshDocuments();
    if (!isTauri()) return;
    void invoke<{ ocrAvailable: boolean; audioStudioAvailable: boolean }>("check_capabilities")
      .then(setCapabilities)
      .catch(() => undefined);
    void invoke<{ name: string; size: number }[]>("list_local_models")
      .then((models) => {
        if (models.length > 0) {
          setAvailableModels(models.map((m) => m.name));
        }
      })
      .catch(() => undefined);
    void invoke<{ dataDir: string; totalBytes: number; documentCount: number }>("get_storage_stats")
      .then(setStorageStats)
      .catch(() => undefined);
    void invoke<Record<string, string>>("get_app_settings")
      .then((saved) => {
        if (saved.chat_model) setChatModel(saved.chat_model);
        if (saved.username) setUsername(saved.username);
        if (saved.theme === "dark" || saved.theme === "light") setTheme(saved.theme);
      })
      .catch(() => undefined);
  }, []);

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
      const doc = await invoke<LibraryDocument>("import_pdf", { path: selected });
      refreshDocuments();
      setActiveDoc(doc);
      setView("workspace");
    } catch (err) {
      setStatusError(String(err));
    }
  };

  return (
    <>
      {statusError && (
        <div
          role="alert"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-light-error-container text-light-on-error-container text-body-md shadow-md flex items-center gap-2"
        >
          <span>{statusError}</span>
          <button type="button" onClick={() => setStatusError(null)} className="font-bold">×</button>
        </div>
      )}

      {view === "welcome" && (
        <WelcomeScreen onNext={() => setView("setup")} />
      )}

      {view === "setup" && (
        <InitialSetupScreen
          onFinish={(cfg) => {
            window.localStorage.setItem("lectio_welcome_seen", "1");
            updateUsername(cfg.username);
            updateTheme(cfg.theme);
            updateChatModel(cfg.chatModel);
            persistSetting("embed_model", cfg.embedModel);
            persistSetting("library_dir", cfg.libraryDir);
            persistSetting("models_dir", cfg.modelsDir);
            persistSetting("check_updates", String(cfg.checkUpdates));
            setView("library");
          }}
        />
      )}

      {view === "library" && (
        <NotebooksScreen
          documents={documents}
          filter={filter}
          layout={layout}
          setFilter={setFilter}
          setLayout={setLayout}
          openSettings={() => openSettingsAt("general")}
          onReplayWelcome={() => setView("welcome")}
          onNewNotebook={() => void handleImportPdf()}
          onRenameDoc={(id, title) => void handleRenameDocument(id, title)}
          onSetDocIcon={(id, icon) => void handleSetDocumentIcon(id, icon)}
          onReindexDoc={(id) => void handleReindexDocument(id)}
          onDeleteDoc={(id) => void handleDeleteDocument(id)}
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
          chatModel={chatModel}
          availableModels={availableModels}
          onModelChange={updateChatModel}
          audioStudioAvailable={capabilities.audioStudioAvailable}
          onImportPdf={() => void handleImportPdf()}
          goHome={() => {
            refreshDocuments();
            setView("library");
          }}
          openSettings={(tab) => openSettingsAt(tab ?? "general")}
        />
      )}

      <AnimatePresence>
        {settingsOpen && (
          <SettingsDialog
            initialTab={settingsTab}
            chatModel={chatModel}
            setChatModel={updateChatModel}
            availableModels={availableModels}
            username={username}
            setUsername={updateUsername}
            theme={theme}
            setTheme={updateTheme}
            capabilities={capabilities}
            storageStats={storageStats}
            onPersistSetting={persistSetting}
            close={() => setSettingsOpen(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}

/* ============================================================================
   ÉCRAN 1 : Accueil — Fond Sauge & Papier (1_accueil.raw.html)
============================================================================ */
function WelcomeScreen({ onNext }: { onNext: () => void }) {
  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col justify-between shader-fallback-sage">
      <SageShaderBg animated />
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0"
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
   ÉCRAN 2 : Configuration initiale (Onboarding 3 étapes sans scroll)
============================================================================ */
type SetupResult = {
  username: string;
  theme: "light" | "dark";
  libraryDir: string;
  modelsDir: string;
  chatModel: string;
  embedModel: string;
  checkUpdates: boolean;
};

function InitialSetupScreen({ onFinish }: { onFinish: (cfg: SetupResult) => void }) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [username, setUsername] = useState(() => window.localStorage.getItem("lectio_username") || "");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [libraryDir, setLibraryDir] = useState("~/Documents/Lectio/Cours");
  const [modelsDir, setModelsDir] = useState("~/Documents/Lectio/Modeles");
  const [modelSource, setModelSource] = useState<"download" | "local">("download");
  const [chatModel, setChatModel] = useState("qwen2.5:3b");
  const [embedModel, setEmbedModel] = useState("nomic-embed-text");
  const [detectedModels, setDetectedModels] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pullStatus, setPullStatus] = useState<string | null>(null);
  const [installOcr, setInstallOcr] = useState(true);
  const [installAudioStudio, setInstallAudioStudio] = useState(false);
  const [checkUpdates, setCheckUpdates] = useState(true);

  const steps = [
    { id: 0 as const, label: "Profil & thème", icon: "person" },
    { id: 1 as const, label: "Dossiers & modèles", icon: "memory" },
    { id: 2 as const, label: "Modules & mises à jour", icon: "tune" },
  ];

  const pickDirectory = async (setter: (val: string) => void) => {
    if (!isTauri()) return;
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string" && picked.trim()) {
      setter(picked);
    }
  };

  const handleScanLocalModels = async () => {
    setScanning(true);
    setPullStatus(null);
    if (isTauri()) {
      try {
        const models = await invoke<{ name: string; size: number }[]>("list_local_models");
        const names = models.map((m) => m.name);
        setDetectedModels(names);
        if (names.length > 0 && !names.includes(chatModel)) {
          setChatModel(names[0]);
        }
      } catch {
        setDetectedModels([]);
        setPullStatus("Ollama non détecté sur localhost:11434.");
      } finally {
        setScanning(false);
      }
    } else {
      setTimeout(() => {
        setDetectedModels(["qwen2.5:3b", "qwen2.5:7b", "nomic-embed-text", "bge-m3"]);
        setScanning(false);
      }, 250);
    }
  };

  const handlePullSelectedModels = async () => {
    if (!isTauri()) return;
    setPullStatus(`Téléchargement de ${chatModel} et ${embedModel}…`);
    try {
      await invoke("pull_local_model", { model: chatModel });
      await invoke("pull_local_model", { model: embedModel });
      setPullStatus("Modèles téléchargés et prêts.");
    } catch (err) {
      setPullStatus(`Erreur : ${String(err)}`);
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
      checkUpdates,
    });
  };

  const activeBtn =
    "px-3.5 py-1.5 rounded-sm font-label text-label-sm bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change";
  const idleBtn =
    "px-3.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change";

  return (
    <div className="relative h-screen w-full overflow-hidden flex flex-col justify-between shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(60% 54% at 50% 50%, rgba(246, 247, 244, 0.72) 0%, rgba(246, 247, 244, 0.28) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <header className="relative z-10 w-full flex flex-col items-center justify-center pt-gutter-lg px-page-margin gap-gutter-sm shrink-0">
        <div className="flex items-center gap-gutter-sm">
          <LectioBrandMark size={26} />
          <span className="font-headline text-headline-md text-light-on-surface tracking-tight">Lectio</span>
        </div>

        {/* Onboarding Stepper (style onboarding-7) */}
        <nav aria-label="Étapes de configuration" className="flex items-center gap-2 mt-1">
          {steps.map((s, idx) => {
            const isCurrent = step === s.id;
            const isDone = step > s.id;
            return (
              <div key={s.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(s.id)}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-label-sm transition-colors duration-state-change ease-state-change ${
                    isCurrent
                      ? "bg-light-primary text-light-on-primary border-light-primary"
                      : isDone
                        ? "bg-light-surface-container-lowest text-light-primary border-light-primary/40"
                        : "bg-light-surface-container-lowest/80 text-light-on-surface-variant border-light-outline-variant hover:text-light-on-surface"
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                    {isDone ? "check_circle" : s.icon}
                  </span>
                  <span>{idx + 1}. {s.label}</span>
                </button>
                {idx < steps.length - 1 && (
                  <span className="w-6 h-px bg-light-outline-variant" aria-hidden="true" />
                )}
              </div>
            );
          })}
        </nav>
      </header>

      <main className="relative z-10 flex-1 min-h-0 flex items-center justify-center px-page-margin py-gutter-md">
        <section
          aria-labelledby="setup-heading"
          className="w-full max-w-2xl bg-light-surface-container-lowest border border-light-outline-variant rounded-lg overflow-hidden shadow-sm"
        >
          {/* Étape 1 : Profil & Apparence */}
          {step === 0 && (
            <div key="step-0" className="step-enter">
              <div className="px-gutter-xl pt-gutter-lg pb-gutter-md border-b border-light-outline-variant">
                <h1 id="setup-heading" className="font-headline text-headline-md text-light-on-surface mb-1">
                  Bienvenue sur Lectio
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Personnalisez votre espace de travail local avant de choisir vos modèles.
                </p>
              </div>

              <div className="divide-y divide-light-outline-variant px-gutter-xl">
                <div className="py-gutter-md flex flex-col gap-2">
                  <label htmlFor="setup-username" className="font-label text-label-lg text-light-on-surface">
                    Votre nom ou pseudonyme
                  </label>
                  <p className="font-body text-body-md text-light-on-surface-variant">
                    Utilisé uniquement localement dans votre espace de révision.
                  </p>
                  <input
                    id="setup-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Ex. Euloge"
                    className="w-full px-3.5 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-body text-body-md text-light-on-surface placeholder:text-light-on-surface-variant focus:border-light-primary focus:ring-0 focus:outline-none"
                  />
                </div>

                <div className="py-gutter-md flex flex-col gap-3">
                  <div>
                    <span className="font-label text-label-lg text-light-on-surface">Thème de l’interface</span>
                    <p className="font-body text-body-md text-light-on-surface-variant">
                      Modifiable à tout moment depuis les paramètres.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-gutter-md">
                    <button
                      type="button"
                      onClick={() => setTheme("light")}
                      className={`p-3.5 rounded-DEFAULT border text-left flex items-center justify-between transition-colors duration-state-change ${
                        theme === "light"
                          ? "border-light-primary bg-light-surface-container-low"
                          : "border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="material-symbols-outlined text-body-lg text-light-primary">light_mode</span>
                        <div>
                          <div className="font-label text-label-lg text-light-on-surface">Clair</div>
                          <div className="font-body text-label-sm text-light-on-surface-variant">Sauge & Papier</div>
                        </div>
                      </div>
                      {theme === "light" && (
                        <span className="material-symbols-outlined text-body-lg text-light-primary">check_circle</span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setTheme("dark")}
                      className={`p-3.5 rounded-DEFAULT border text-left flex items-center justify-between transition-colors duration-state-change ${
                        theme === "dark"
                          ? "border-light-primary bg-light-surface-container-low"
                          : "border-light-outline-variant bg-light-surface-container-lowest hover:bg-light-surface-container-low"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant">dark_mode</span>
                        <div>
                          <div className="font-label text-label-lg text-light-on-surface">Sombre</div>
                          <div className="font-body text-label-sm text-light-on-surface-variant">Bientôt activé</div>
                        </div>
                      </div>
                      {theme === "dark" && (
                        <span className="material-symbols-outlined text-body-lg text-light-primary">check_circle</span>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Étape 2 : Dossiers & Modèles locaux */}
          {step === 1 && (
            <div key="step-1" className="step-enter">
              <div className="px-gutter-xl pt-gutter-lg pb-gutter-md border-b border-light-outline-variant">
                <h1 id="setup-heading" className="font-headline text-headline-md text-light-on-surface mb-1">
                  Stockage & modèles locaux
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Définissez vos dossiers locaux et les deux modèles requis (synthèse et embeddings).
                </p>
              </div>

              <div className="divide-y divide-light-outline-variant px-gutter-xl">
                <div className="py-3.5 grid grid-cols-2 gap-gutter-md">
                  <div className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface">Bibliothèque des cours PDF</span>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant">
                      <span className="font-mono text-mono-xs text-light-on-surface truncate">{libraryDir}</span>
                      <button
                        type="button"
                        onClick={() => void pickDirectory(setLibraryDir)}
                        className="font-label text-label-sm text-light-primary hover:underline shrink-0"
                      >
                        Changer
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="font-label text-label-sm text-light-on-surface">Dossier des modèles IA</span>
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant">
                      <span className="font-mono text-mono-xs text-light-on-surface truncate">{modelsDir}</span>
                      <button
                        type="button"
                        onClick={() => void pickDirectory(setModelsDir)}
                        className="font-label text-label-sm text-light-primary hover:underline shrink-0"
                      >
                        Changer
                      </button>
                    </div>
                  </div>
                </div>

                <div className="py-3.5 flex items-center justify-between gap-gutter-md">
                  <div>
                    <span className="font-label text-label-lg text-light-on-surface">Source des modèles</span>
                    <p className="font-body text-body-md text-light-on-surface-variant">
                      Télécharger les modèles recommandés ou détecter ceux déjà sur votre PC.
                    </p>
                  </div>
                  <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5">
                    <button
                      type="button"
                      onClick={() => setModelSource("download")}
                      className={modelSource === "download" ? activeBtn : idleBtn}
                    >
                      Télécharger
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModelSource("local");
                        if (detectedModels.length === 0) void handleScanLocalModels();
                      }}
                      className={modelSource === "local" ? activeBtn : idleBtn}
                    >
                      Sur ce PC
                    </button>
                  </div>
                </div>

                {modelSource === "local" ? (
                  <div className="py-2.5 flex items-center justify-between gap-2 bg-light-surface-container-low/60 -mx-gutter-xl px-gutter-xl">
                    <span className="font-mono text-mono-xs text-light-on-surface-variant truncate">
                      {scanning
                        ? "Recherche des modèles sur votre PC…"
                        : pullStatus
                          ? pullStatus
                          : detectedModels.length > 0
                            ? `${detectedModels.length} détectés : ${detectedModels.join(", ")}`
                            : "Aucun modèle scanné pour l’instant."}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleScanLocalModels()}
                      className="px-3 py-1 rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-lowest font-label text-label-sm text-light-on-surface hover:bg-light-surface-container shrink-0"
                    >
                      Rechercher
                    </button>
                  </div>
                ) : (
                  <div className="py-2.5 flex items-center justify-between gap-2 bg-light-surface-container-low/60 -mx-gutter-xl px-gutter-xl">
                    <span className="font-mono text-mono-xs text-light-on-surface-variant truncate">
                      {pullStatus ?? `Prêt à installer ${chatModel} + ${embedModel} via Ollama.`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handlePullSelectedModels()}
                      className="px-3 py-1 rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-lowest font-label text-label-sm text-light-on-surface hover:bg-light-surface-container shrink-0"
                    >
                      Télécharger maintenant
                    </button>
                  </div>
                )}

                <div className="py-3.5 grid grid-cols-2 gap-gutter-md">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="chat-model-select" className="font-label text-label-sm text-light-on-surface">
                      Modèle de chat (obligatoire)
                    </label>
                    <select
                      id="chat-model-select"
                      value={chatModel}
                      onChange={(e) => setChatModel(e.target.value)}
                      className="px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-mono text-mono-xs text-light-on-surface focus:border-light-primary focus:ring-0"
                    >
                      <option value="qwen2.5:3b">qwen2.5:3b (Recommandé · ~2 Go)</option>
                      <option value="qwen2.5:7b">qwen2.5:7b (Précis · ~4.7 Go)</option>
                      <option value="gemma2:9b">gemma2:9b (Avancé · ~5.4 Go)</option>
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="embed-model-select" className="font-label text-label-sm text-light-on-surface">
                      Modèle d’embedding (obligatoire)
                    </label>
                    <select
                      id="embed-model-select"
                      value={embedModel}
                      onChange={(e) => setEmbedModel(e.target.value)}
                      className="px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-mono text-mono-xs text-light-on-surface focus:border-light-primary focus:ring-0"
                    >
                      <option value="nomic-embed-text">nomic-embed-text (~274 Mo)</option>
                      <option value="bge-m3">bge-m3 (Multilingue FR · ~1.2 Go)</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Étape 3 : Modules optionnels & Mises à jour */}
          {step === 2 && (
            <div key="step-2" className="step-enter">
              <div className="px-gutter-xl pt-gutter-lg pb-gutter-md border-b border-light-outline-variant">
                <h1 id="setup-heading" className="font-headline text-headline-md text-light-on-surface mb-1">
                  Modules complémentaires
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Activez les outils optionnels selon vos besoins. Modifiable plus tard dans Paramètres.
                </p>
              </div>

              <div className="divide-y divide-light-outline-variant px-gutter-xl">
                <div className="py-gutter-md flex items-center justify-between gap-gutter-lg">
                  <div className="flex items-start gap-gutter-md min-w-0">
                    <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0">document_scanner</span>
                    <div>
                      <span className="font-label text-label-lg text-light-on-surface">OCR pour PDF scannés (Tesseract)</span>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Permet de lire et indexer les documents scannés ou images.
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5">
                    <button type="button" onClick={() => setInstallOcr(true)} className={installOcr ? activeBtn : idleBtn}>Oui</button>
                    <button type="button" onClick={() => setInstallOcr(false)} className={!installOcr ? activeBtn : idleBtn}>Non</button>
                  </div>
                </div>

                <div className="py-gutter-md flex items-center justify-between gap-gutter-lg">
                  <div className="flex items-start gap-gutter-md min-w-0">
                    <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0">podcasts</span>
                    <div>
                      <span className="font-label text-label-lg text-light-on-surface">Studio Audio / Vidéo (Whisper)</span>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Active la génération et transcription audio locale si un modèle compatible est installé.
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5">
                    <button type="button" onClick={() => setInstallAudioStudio(true)} className={installAudioStudio ? activeBtn : idleBtn}>Oui</button>
                    <button type="button" onClick={() => setInstallAudioStudio(false)} className={!installAudioStudio ? activeBtn : idleBtn}>Non</button>
                  </div>
                </div>

                <div className="py-gutter-md flex items-center justify-between gap-gutter-lg">
                  <div className="flex items-start gap-gutter-md min-w-0">
                    <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0">sync</span>
                    <div>
                      <span className="font-label text-label-lg text-light-on-surface">Rechercher les mises à jour</span>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Vérifie discrètement si une nouvelle version de Lectio est disponible.
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5">
                    <button type="button" onClick={() => setCheckUpdates(true)} className={checkUpdates ? activeBtn : idleBtn}>Activé</button>
                    <button type="button" onClick={() => setCheckUpdates(false)} className={!checkUpdates ? activeBtn : idleBtn}>Désactivé</button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Card Footer */}
          <div className="px-gutter-xl py-gutter-md bg-light-surface-container-low border-t border-light-outline-variant flex items-center justify-between gap-gutter-md">
            <span className="font-body text-body-md text-light-on-surface-variant">
              Étape {step + 1} sur {steps.length} · Tout reste local.
            </span>
            <div className="flex items-center gap-2">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2)}
                  className="inline-flex items-center justify-center px-4 py-2 rounded-full border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change"
                >
                  Précédent
                </button>
              )}
              {step < 2 ? (
                <button
                  type="button"
                  onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2)}
                  className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container active:scale-95 transition-colors duration-state-change"
                >
                  <span className="font-label text-label-lg">Suivant</span>
                  <span className="material-symbols-outlined text-body-lg" aria-hidden="true">chevron_right</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleComplete}
                  className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container active:scale-95 transition-colors duration-state-change"
                >
                  <span className="font-label text-label-lg">Terminer la configuration</span>
                  <span className="material-symbols-outlined text-body-lg" aria-hidden="true">check</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 h-4" aria-hidden="true" />
    </div>
  );
}

/* ============================================================================
   ÉCRAN 3 : Mes notebooks — Lectio (3_notebooks.raw.html)
============================================================================ */
type NotebookSort = "recent" | "alpha-asc" | "alpha-desc" | "pages";

const EMOJI_PRESETS = ["📚", "🧠", "⚖️", "💻", "🔬", "📊", "🌐", "📝", "🎓", "📖"];

function NotebooksScreen({
  documents,
  filter,
  layout,
  setFilter,
  setLayout,
  openSettings,
  onReplayWelcome,
  onNewNotebook,
  onRenameDoc,
  onSetDocIcon,
  onReindexDoc,
  onDeleteDoc,
  openDocument,
}: {
  documents: LibraryDocument[];
  filter: string;
  layout: Layout;
  setFilter: (value: string) => void;
  setLayout: (value: Layout) => void;
  openSettings: () => void;
  onReplayWelcome: () => void;
  onNewNotebook: () => void;
  onRenameDoc: (id: number, title: string) => void;
  onSetDocIcon: (id: number, icon: string) => void;
  onReindexDoc: (id: number) => void;
  onDeleteDoc: (id: number) => void;
  openDocument: (doc: LibraryDocument | null) => void;
}) {
  const [sortBy, setSortBy] = useState<NotebookSort>("recent");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [cardMenuKey, setCardMenuKey] = useState<string | null>(null);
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
    const base = documents.map((doc) => ({
      key: String(doc.id),
      docId: doc.id as number | null,
      title: doc.title,
      meta: `${doc.pageCount} pages · document local`,
      pageCount: doc.pageCount,
      icon: doc.icon || iconOverrides[String(doc.id)] || "picture_as_pdf",
      doc,
    }));

    const filtered = base.filter((c) => c.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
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
  }, [documents, filter, sortBy, demoOverrides, iconOverrides]);

  const sortLabels: { id: NotebookSort; label: string }[] = [
    { id: "recent", label: "Plus récents" },
    { id: "alpha-asc", label: "Nom (A → Z)" },
    { id: "alpha-desc", label: "Nom (Z → A)" },
    { id: "pages", label: "Nombre de pages" },
  ];

  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(64% 58% at 50% 45%, rgba(246, 247, 244, 0.68) 0%, rgba(246, 247, 244, 0.25) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <header className="relative z-10 w-full px-page-margin py-gutter-md border-b border-light-outline-variant bg-light-surface-container-low/80 backdrop-blur-sm flex items-center justify-between gap-gutter-lg">
        <div className="flex items-center gap-gutter-sm shrink-0">
          <LectioBrandMark size={26} />
          <span className="font-headline text-headline-md text-light-on-surface tracking-tight">Lectio</span>
        </div>

        <div className="flex items-center gap-gutter-md">
          {/* Bouton temporaire de dev — à retirer à la fin */}
          <button
            type="button"
            onClick={onReplayWelcome}
            className="px-3 py-1.5 rounded-DEFAULT text-label-sm text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            Revoir 1ʳᵉ page
          </button>

          <div className="w-72 flex items-center gap-gutter-sm px-3.5 py-2 rounded-full bg-light-surface-container-lowest border border-light-outline-variant focus-within:border-light-primary transition-colors duration-state-change ease-state-change">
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

          <div className="inline-flex items-center rounded-full border border-light-outline-variant bg-light-surface-container-lowest p-0.5 shrink-0" role="group" aria-label="Mode d’affichage">
            <button
              type="button"
              onClick={() => setLayout("grid")}
              aria-label="Affichage en mosaïque"
              className={
                layout === "grid"
                  ? "inline-flex items-center justify-center w-8 h-8 rounded-full bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change"
                  : "inline-flex items-center justify-center w-8 h-8 rounded-full text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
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
                  ? "inline-flex items-center justify-center w-8 h-8 rounded-full bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change"
                  : "inline-flex items-center justify-center w-8 h-8 rounded-full text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              }
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">view_list</span>
            </button>
          </div>

          <button
            type="button"
            onClick={openSettings}
            aria-label="Paramètres"
            className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-lg" aria-hidden="true">settings</span>
          </button>
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-page-margin py-gutter-xl flex flex-col gap-gutter-lg">
        <div className="flex items-center justify-between gap-gutter-md">
          <div className="relative flex items-center gap-gutter-sm">
            <h1 className="font-headline text-headline-md text-light-on-surface">Mes notebooks</h1>
            <button
              type="button"
              onClick={() => setSortMenuOpen((v) => !v)}
              aria-label="Trier les notebooks"
              aria-expanded={sortMenuOpen}
              className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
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
                  className="absolute top-full left-0 mt-2 w-52 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest shadow-lg p-1.5 z-30"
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
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-DEFAULT text-left font-label text-label-sm transition-colors ${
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

          <button
            type="button"
            onClick={onNewNotebook}
            className="inline-flex items-center justify-center gap-2 px-5 py-2 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary active:scale-95 transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-lg" aria-hidden="true">add</span>
            <span className="font-label text-label-lg">Nouveau notebook</span>
          </button>
        </div>

        {cards.length === 0 ? (
          <div className="py-16 px-gutter-lg rounded-xl border border-dashed border-light-outline-variant bg-light-surface-container-lowest/80 text-center flex flex-col items-center gap-gutter-md">
            <div className="w-12 h-12 rounded-lg bg-light-surface-container flex items-center justify-center text-light-primary">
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
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-state-change"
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
                    ? "relative group h-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between gap-gutter-lg hover:bg-light-surface-container-low transition-colors duration-state-change ease-state-change cursor-pointer"
                    : "relative group bg-light-surface-container-lowest border border-light-outline-variant rounded-lg px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md hover:bg-light-surface-container-low transition-colors duration-state-change ease-state-change cursor-pointer"
                }
              >
                <div className={layout === "grid" ? "flex items-start justify-between gap-gutter-sm" : "flex items-center gap-gutter-md order-2"}>
                  <div className="w-10 h-10 rounded-DEFAULT bg-light-surface-container flex items-center justify-center text-light-on-surface shrink-0">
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
                    className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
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
                      className="absolute top-12 right-4 z-30 w-52 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest shadow-lg p-1.5 flex flex-col gap-0.5"
                      role="menu"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuKey(null);
                          setRenameTarget({ key: card.key, docId: card.docId, title: card.title });
                          setRenameValue(card.title);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-DEFAULT text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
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
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-DEFAULT text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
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
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-DEFAULT text-left font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
                        >
                          <span className="material-symbols-outlined text-[16px]">refresh</span>
                          <span>Réindexer les vecteurs</span>
                        </button>
                      )}
                      <div className="my-0.5 border-t border-light-outline-variant/60" />
                      <button
                        type="button"
                        onClick={() => {
                          setCardMenuKey(null);
                          if (card.docId !== null) {
                            if (window.confirm(`Supprimer définitivement « ${card.title} » ?`)) {
                              onDeleteDoc(card.docId);
                            }
                          } else {
                            setDemoOverrides((prev) => ({
                              ...prev,
                              [card.key]: { ...prev[card.key], deleted: true },
                            }));
                          }
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-DEFAULT text-left font-label text-label-sm text-light-error hover:bg-light-error-container/50"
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
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg shadow-xl flex flex-col gap-gutter-md"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">Modifier le nom</h2>
                <button type="button" onClick={() => setRenameTarget(null)} className="text-light-on-surface-variant hover:text-light-on-surface">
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
                className="w-full px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-body text-body-md text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  className="px-4 py-1.5 rounded-full border border-light-outline-variant text-label-sm text-light-on-surface hover:bg-light-surface-container"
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
                  className="px-4 py-1.5 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container text-label-sm disabled:opacity-50"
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
            className="fixed inset-0 z-50 flex items-center justify-center p-gutter-lg bg-light-on-surface/20 backdrop-blur-sm"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg shadow-xl flex flex-col gap-gutter-md"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">Icône pour « {iconTarget.title} »</h2>
                <button type="button" onClick={() => setIconTarget(null)} className="text-light-on-surface-variant hover:text-light-on-surface">
                  <span className="material-symbols-outlined text-body-lg">close</span>
                </button>
              </div>
              <div className="grid grid-cols-5 gap-2">
                {EMOJI_PRESETS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => saveIcon(iconTarget.key, iconTarget.docId, emoji)}
                    className="h-11 rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container text-xl flex items-center justify-center transition-colors"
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
                  className="flex-1 px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-body text-body-md text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!customEmoji.trim()}
                  onClick={() => saveIcon(iconTarget.key, iconTarget.docId, customEmoji.trim())}
                  className="px-4 py-2 rounded-full bg-light-primary text-light-on-primary text-label-sm disabled:opacity-50"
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
   ÉCRAN 4 : Espace de travail — Lectio (4_workspace.raw.html)
============================================================================ */
function WorkspaceScreen({
  activeDoc,
  documents,
  chatModel,
  availableModels,
  onModelChange,
  audioStudioAvailable,
  onImportPdf,
  goHome,
  openSettings,
}: {
  activeDoc: LibraryDocument | null;
  documents: LibraryDocument[];
  chatModel: string;
  availableModels: string[];
  onModelChange: (model: string) => void;
  audioStudioAvailable: boolean;
  onImportPdf: () => void;
  goHome: () => void;
  openSettings: (tab?: SettingsTabKey) => void;
}) {
  const [question, setQuestion] = useState("");
  const [effort, setEffort] = useState<ReasoningEffort>("Équilibré");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [chatTitle, setChatTitle] = useState<string>(
    activeDoc ? activeDoc.title : "Complexité des arbres AVL"
  );
  const [editingTitle, setEditingTitle] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [studioLoading, setStudioLoading] = useState(false);
  const [studioAlert, setStudioAlert] = useState<{ label: string; tab: SettingsTabKey } | null>(null);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [previewPage, setPreviewPage] = useState<{ pageNo: number; src: string | null } | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    activeDoc ? [activeDoc.id] : documents.map((d) => d.id)
  );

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
      let list = await invoke<Session[]>("list_sessions", { documentId: activeDoc.id });
      if (list.length === 0) {
        const created = await invoke<Session>("create_session", {
          documentId: activeDoc.id,
          title: `Session · ${activeDoc.title}`,
        });
        list = [created];
      }
      if (cancelled) return;
      setSessions(list);
      setSessionId(list[0].id);
      const history = await invoke<Message[]>("get_session_messages", { sessionId: list[0].id });
      if (!cancelled) setMessages(history);
      const savedNotes = await invoke<NoteItem[]>("list_notes", { documentId: activeDoc.id });
      if (!cancelled) setNotes(savedNotes);
    }

    void initWorkspace();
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

  const handleSend = async (
    textArg?: string,
    opts?: { webSearch: boolean; effort: ReasoningEffort }
  ) => {
    const trimmed = (textArg ?? question).trim();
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
        effort: opts?.effort ?? effort,
      });
      const history = await invoke<Message[]>("get_session_messages", { sessionId });
      setMessages(history.length > 0 ? history : [assistantMsg]);
    } finally {
      setLoading(false);
    }
  };

  const selectSession = async (s: Session) => {
    setSessionId(s.id);
    setChatTitle(s.title);
    if (!isTauri()) return;
    const history = await invoke<Message[]>("get_session_messages", { sessionId: s.id });
    setMessages(history);
  };

  const handleNewSession = async () => {
    if (!isTauri() || !activeDoc) return;
    const created = await invoke<Session>("create_session", {
      documentId: activeDoc.id,
      title: `Session ${sessions.length + 1}`,
    });
    setSessions((prev) => [created, ...prev]);
    setSessionId(created.id);
    setChatTitle(created.title);
    setMessages([]);
  };

  const handleDeleteSession = async (id: number) => {
    if (!isTauri()) return;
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
  };

  const commitTitleRename = async () => {
    setEditingTitle(false);
    const trimmed = chatTitle.trim();
    if (!trimmed || !isTauri() || sessionId === null) return;
    await invoke("rename_session", { sessionId, title: trimmed });
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, title: trimmed } : s)));
  };

  const handleCreateNote = async () => {
    if (!isTauri() || !noteBody.trim()) return;
    await invoke<NoteItem>("create_note", {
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
  };

  const handleDeleteNote = async (noteId: number) => {
    if (!isTauri()) return;
    await invoke("delete_note", { noteId });
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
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
      const savedNotes = await invoke<NoteItem[]>("list_notes", {
        documentId: activeDoc ? activeDoc.id : null,
      });
      setNotes(savedNotes);
    } finally {
      setStudioLoading(false);
    }
  };

  const openPagePreview = async (pageNo: number, docId?: number | null) => {
    const targetDocId = docId ?? activeDoc?.id ?? selectedIds[0];
    if (!isTauri() || !targetDocId) {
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

  const studioTiles: {
    icon: string;
    label: string;
    action?: "quiz" | "report" | "mindmap";
    configTab?: SettingsTabKey;
    configured?: boolean;
  }[] = [
    { icon: "description", label: "Word", configTab: "office", configured: false },
    { icon: "picture_as_pdf", label: "PDF", configTab: "studio", configured: false },
    { icon: "account_tree", label: "Carte mentale", action: "mindmap", configured: true },
    { icon: "style", label: "Fiches", action: "report", configured: true },
    { icon: "quiz", label: "Quiz", action: "quiz", configured: true },
    { icon: "podcasts", label: "Podcast", configTab: "studio", configured: audioStudioAvailable },
  ];

  const sourceCount = documents.length > 0 ? selectedIds.length : 3;

  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(64% 58% at 50% 45%, rgba(246, 247, 244, 0.72) 0%, rgba(246, 247, 244, 0.30) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      {/* Top Global Window Bar */}
      <header className="relative z-10 w-full h-10 px-gutter-sm border-b border-light-outline-variant bg-light-surface-container-low/80 backdrop-blur-sm flex items-center justify-between shrink-0">
        <div className="flex items-center gap-gutter-xs">
          <button
            type="button"
            onClick={() => setLeftOpen((v) => !v)}
            aria-label="Afficher ou masquer la barre latérale"
            className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">dock_to_right</span>
          </button>
          <button
            type="button"
            onClick={goHome}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface font-label text-label-sm transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">arrow_back</span>
            <span>Mes notebooks</span>
          </button>
        </div>

        <div className="flex items-center gap-gutter-xs">
          <button
            type="button"
            aria-label="Mises à jour locales"
            className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">arrow_circle_up</span>
          </button>
          <button
            type="button"
            onClick={() => setRightOpen((v) => !v)}
            aria-label="Afficher ou masquer le panneau Studio"
            className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-body-md" aria-hidden="true">dock_to_left</span>
          </button>
        </div>
      </header>

      {/* Main 3-Column Desktop Workspace */}
      <div className="relative z-10 flex-1 flex min-w-0">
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
              className="shrink-0 overflow-hidden bg-light-surface-container-low/75 backdrop-blur-sm border-r border-light-outline-variant flex flex-col justify-between"
            >
            <div className="flex flex-col">
              <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">Sources</h2>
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

              <div className="px-gutter-sm pt-gutter-sm">
                <div className="rounded-lg bg-light-surface-container-lowest border border-light-outline-variant p-gutter-sm flex flex-col gap-gutter-sm">
                  <input
                    type="text"
                    aria-label="Rechercher de nouvelles sources"
                    placeholder="Rechercher de nouvelles sources"
                    className="w-full border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0 focus:outline-none"
                  />
                  <div className="flex items-center justify-between gap-gutter-xs">
                    <div className="flex items-center gap-gutter-xs">
                      <button type="button" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-light-surface-container text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-high transition-colors duration-state-change ease-state-change">
                        <span className="material-symbols-outlined text-body-md" aria-hidden="true">language</span>
                        <span>Web</span>
                        <span className="material-symbols-outlined text-body-md" aria-hidden="true">expand_more</span>
                      </button>
                      <button type="button" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-light-surface-container text-light-on-surface font-label text-label-sm hover:bg-light-surface-container-high transition-colors duration-state-change ease-state-change">
                        <span className="material-symbols-outlined text-body-md" aria-hidden="true">manage_search</span>
                        <span>Fast Research</span>
                        <span className="material-symbols-outlined text-body-md" aria-hidden="true">expand_more</span>
                      </button>
                    </div>
                    <button type="button" aria-label="Lancer la recherche de sources" className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change shrink-0">
                      <span className="material-symbols-outlined text-body-md" aria-hidden="true">arrow_forward</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="px-gutter-md pt-gutter-md pb-gutter-xs flex items-center justify-between">
                <button type="button" aria-label="Filtrer les sources" className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change">
                  <span className="material-symbols-outlined text-body-md" aria-hidden="true">sort</span>
                </button>
                <label className="inline-flex items-center gap-gutter-sm cursor-pointer select-none">
                  <span className="font-label text-label-sm text-light-on-surface">Tout sélectionner</span>
                  <input
                    type="checkbox"
                    checked={documents.length === 0 || selectedIds.length === documents.length}
                    onChange={() =>
                      setSelectedIds(selectedIds.length === documents.length ? [] : documents.map((d) => d.id))
                    }
                    className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary"
                  />
                </label>
              </div>

              <ul className="px-gutter-sm py-gutter-xs flex flex-col gap-0.5" aria-label="Liste des sources importées">
                {documents.length > 0 ? (
                  documents.map((doc) => (
                    <li key={doc.id}>
                      <label className="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT hover:bg-light-surface-container cursor-pointer transition-colors duration-state-change ease-state-change">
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
                ) : (
                  <>
                    <li>
                      <label className="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT hover:bg-light-surface-container cursor-pointer">
                        <span className="flex items-center gap-gutter-sm min-w-0">
                          <span className="material-symbols-outlined text-body-lg text-light-on-surface shrink-0">picture_as_pdf</span>
                          <span className="font-body text-body-md text-light-on-surface truncate">Structures_Arbres_Graphes.pdf</span>
                        </span>
                        <input type="checkbox" defaultChecked className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary shrink-0" />
                      </label>
                    </li>
                    <li>
                      <label className="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT hover:bg-light-surface-container cursor-pointer">
                        <span className="flex items-center gap-gutter-sm min-w-0">
                          <span className="material-symbols-outlined text-body-lg text-light-on-surface shrink-0">picture_as_pdf</span>
                          <span className="font-body text-body-md text-light-on-surface truncate">Cours_Algorithmique_L2.pdf</span>
                        </span>
                        <input type="checkbox" defaultChecked className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary shrink-0" />
                      </label>
                    </li>
                    <li>
                      <label className="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT hover:bg-light-surface-container cursor-pointer">
                        <span className="flex items-center gap-gutter-sm min-w-0">
                          <span className="material-symbols-outlined text-body-lg text-light-on-surface shrink-0">slideshow</span>
                          <span className="font-body text-body-md text-light-on-surface truncate">soutenance_cours.pptx</span>
                        </span>
                        <input type="checkbox" defaultChecked className="w-4 h-4 rounded-sm border-light-outline text-light-primary focus:ring-light-primary shrink-0" />
                      </label>
                    </li>
                  </>
                )}
              </ul>

              <div className="mt-gutter-md border-t border-light-outline-variant flex flex-col">
                <div className="px-gutter-md pt-gutter-md pb-gutter-xs flex items-center justify-between gap-gutter-sm">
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

                <ul className="px-gutter-sm py-gutter-xs flex flex-col gap-0.5" aria-label="Historique des chats">
                  {sessions.length > 0 ? (
                    sessions.map((s) => (
                      <li key={s.id} className="group flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void selectSession(s)}
                          className={`flex-1 min-w-0 flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT transition-colors duration-state-change ease-state-change ${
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
                            className="opacity-0 group-hover:opacity-100 p-1 rounded-DEFAULT text-light-on-surface-variant hover:text-light-error transition-opacity"
                          >
                            <span className="material-symbols-outlined text-[16px]">close</span>
                          </button>
                        )}
                      </li>
                    ))
                  ) : (
                    <>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT bg-light-surface-container text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Salut</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Complexité des arbres AVL</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <MessageSquareText className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span className="font-body text-body-md truncate">Correction TD — Graphes orientés</span>
                        </button>
                      </li>
                    </>
                  )}
                </ul>
              </div>
            </div>

            <div className="px-gutter-md py-gutter-sm border-t border-light-outline-variant flex items-center justify-between">
              <button
                type="button"
                onClick={() => openSettings("general")}
                className="inline-flex items-center gap-gutter-xs px-gutter-sm py-1.5 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              >
                <span className="material-symbols-outlined text-body-lg" aria-hidden="true">settings</span>
                <span className="font-label text-label-sm">Paramètres</span>
              </button>
            </div>
            </motion.aside>
          )}
        </AnimatePresence>

        {/* 2. Center Main Chat Pane */}
        <main className="flex-1 min-w-0 bg-light-surface-container-lowest/85 backdrop-blur-sm flex flex-col justify-between">
          <div className="px-gutter-lg pt-gutter-md pb-gutter-sm flex items-center justify-between gap-gutter-md">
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
                className="px-2.5 py-1 rounded-DEFAULT bg-light-surface-container-low border border-light-primary font-label text-label-lg text-light-on-surface focus:ring-0 focus:outline-none min-w-[260px]"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingTitle(true)}
                title="Cliquer pour modifier le titre"
                className="inline-flex items-center gap-gutter-xs px-2 py-1 -ml-2 rounded-DEFAULT text-light-on-surface hover:bg-light-surface-container hover:text-light-primary transition-colors duration-state-change ease-state-change"
              >
                <span className="font-label text-label-lg">{chatTitle}</span>
                <span className="material-symbols-outlined text-[16px] text-light-on-surface-variant" aria-hidden="true">edit</span>
              </button>
            )}
          </div>

          <div className="flex-1 px-gutter-xl py-gutter-lg flex flex-col gap-gutter-xl max-w-4xl w-full mx-auto overflow-y-auto">
            {messages.length > 0 ? (
              <>
                {messages.map((msg) =>
                  msg.role === "user" ? (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-md px-gutter-md py-2.5 rounded-lg bg-light-primary text-light-on-primary">
                        <p className="font-body text-body-md text-pretty">{msg.content}</p>
                      </div>
                    </div>
                  ) : (
                    <article key={msg.id} aria-label="Réponse de Lectio" className="flex flex-col gap-gutter-md">
                      <p className="font-body text-body-lg text-light-on-surface text-pretty whitespace-pre-wrap">
                        {msg.content}
                      </p>
                      {msg.citations.length > 0 && (
                        <div className="flex flex-wrap items-center gap-gutter-sm">
                          <span className="font-label text-label-sm text-light-on-surface-variant">Pages citées :</span>
                          {msg.citations.map((cit, i) => (
                            <button
                              key={cit.chunkId}
                              type="button"
                              onClick={() => void openPagePreview(cit.pageNo, cit.documentId)}
                              className={
                                i === 0
                                  ? "inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-mono text-mono-xs transition-colors duration-state-change ease-state-change"
                                  : "inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-surface-container border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container-high font-mono text-mono-xs transition-colors duration-state-change ease-state-change"
                              }
                            >
                              <span className="material-symbols-outlined text-body-md" aria-hidden="true">description</span>
                              <span>{activeDoc?.title ?? "Document"} · p. {cit.pageNo}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </article>
                  )
                )}
                {loading && (
                  <article aria-label="Réponse de Lectio" className="flex flex-col gap-gutter-md">
                    <p className="font-body text-body-lg text-light-on-surface text-pretty whitespace-pre-wrap">
                      {streamingText || "Recherche dans vos sources…"}
                    </p>
                  </article>
                )}
              </>
            ) : (
              <>
                <div className="flex justify-end">
                  <div className="max-w-md px-gutter-md py-2.5 rounded-lg bg-light-primary text-light-on-primary">
                    <p className="font-body text-body-md text-pretty">
                      Quelle est la complexité d’insertion et de recherche dans un arbre AVL ?
                    </p>
                  </div>
                </div>

                <article aria-label="Réponse de Lectio" className="flex flex-col gap-gutter-md">
                  <p className="font-body text-body-lg text-light-on-surface text-pretty">
                    Dans un arbre AVL à <span className="font-mono">n</span> nœuds, la recherche et l’insertion s’effectuent en temps logarithmique <span className="font-mono font-medium">O(log n)</span> dans le pire des cas. Cette borne est garantie par le facteur d’équilibre maintenu entre <span className="font-mono">-1</span> et <span className="font-mono">+1</span> grâce aux rotations lors de l’insertion.
                  </p>

                  <div className="flex flex-wrap items-center gap-gutter-sm">
                    <span className="font-label text-label-sm text-light-on-surface-variant">Pages citées :</span>
                    <button
                      type="button"
                      onClick={() => void openPagePreview(14)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-mono text-mono-xs transition-colors duration-state-change ease-state-change"
                    >
                      <span className="material-symbols-outlined text-body-md" aria-hidden="true">description</span>
                      <span>Structures_Arbres_Graphes.pdf · p. 14</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void openPagePreview(15)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-surface-container border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container-high font-mono text-mono-xs transition-colors duration-state-change ease-state-change"
                    >
                      <span className="material-symbols-outlined text-body-md" aria-hidden="true">description</span>
                      <span>Structures_Arbres_Graphes.pdf · p. 15</span>
                    </button>
                  </div>

                  <div className="p-gutter-md rounded-md bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-gutter-xs">
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <span className="font-label text-label-sm text-light-on-surface">Passage pertinent retrouvé</span>
                      <span className="font-mono text-mono-xs text-light-on-surface-variant">Page 14</span>
                    </div>
                    <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                      « Théorème 3.4 : La hauteur h d’un arbre AVL de n nœuds vérifie h ≤ 1,44 log₂(n + 2). Par conséquent, toute recherche ou insertion reste bornée par O(log n). »
                    </p>
                  </div>

                  <div className="flex items-center gap-gutter-sm text-light-on-surface-variant">
                    <button type="button" aria-label="Copier la réponse" className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change">
                      <span className="material-symbols-outlined text-body-md" aria-hidden="true">content_copy</span>
                    </button>
                    <span className="font-label text-label-sm">il y a 1 minute</span>
                  </div>
                </article>
              </>
            )}
          </div>

          {/* Bottom Question Composer (PromptInputBox) */}
          <div className="px-gutter-xl pb-gutter-md pt-gutter-sm max-w-4xl w-full mx-auto relative">
            <PromptInputBox
              value={question}
              onValueChange={setQuestion}
              onSend={(msg, opts) => void handleSend(msg, opts)}
              isLoading={loading}
              chatModel={chatModel}
              availableModels={availableModels}
              onModelChange={onModelChange}
              effort={effort}
              onEffortChange={setEffort}
              activeSourcesCount={sourceCount}
            />
          </div>
        </main>

        {/* 3. Right Panel: Studio & Visual Preview */}
        <AnimatePresence initial={false}>
          {rightOpen && (
            <motion.aside
              key="right-sidebar"
              initial={{ width: 0, opacity: 0, x: 16 }}
              animate={{ width: 384, opacity: 1, x: 0 }}
              exit={{ width: 0, opacity: 0, x: 16 }}
              transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
              aria-label="Studio et aperçu des sources"
              className="shrink-0 overflow-hidden bg-light-surface-container-low/75 backdrop-blur-sm border-l border-light-outline-variant flex flex-col"
            >
              {previewPage ? (
                <div className="flex-1 flex flex-col justify-between overflow-hidden">
                  <div className="flex flex-col flex-1 min-h-0">
                    <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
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
                    <div className="px-gutter-md py-gutter-xs border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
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
                        <img src={previewPage.src} alt={`Page ${previewPage.pageNo}`} className="w-full rounded-DEFAULT border border-light-outline-variant" />
                      ) : (
                        <div className="p-gutter-lg rounded-DEFAULT bg-light-surface-container-lowest border border-light-outline-variant text-center text-body-md text-light-on-surface-variant">
                          Aperçu PDF de la page {previewPage.pageNo} (disponible dans l’application Tauri avec Pdfium).
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex flex-col overflow-y-auto">
                  <div className="px-gutter-md pt-gutter-md pb-gutter-sm">
                    <h2 className="font-headline text-title-md text-light-on-surface">Studio</h2>
                  </div>

                  <div className="px-gutter-md grid grid-cols-3 gap-gutter-sm">
                    {studioTiles.map((tile) => (
                      <button
                        key={tile.label}
                        type="button"
                        onClick={() => {
                          if (!tile.configured && tile.configTab) {
                            setStudioAlert({ label: tile.label, tab: tile.configTab });
                            return;
                          }
                          setStudioAlert(null);
                          if (tile.action) void runStudio(tile.action);
                        }}
                        className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-DEFAULT bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
                      >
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
                        className="mx-gutter-md mt-gutter-sm p-2.5 rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-lowest flex items-center justify-between gap-2"
                      >
                        <span className="font-body text-label-sm text-light-on-surface-variant">
                          « {studioAlert.label} » nécessite une configuration locale.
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

                  {/* Séparateur visuel net entre les outils Studio et les Artefacts */}
                  <div className="mt-gutter-lg mx-gutter-md pt-gutter-md border-t border-dashed border-light-outline-variant pb-gutter-sm">
                    <h3 className="font-label text-label-lg text-light-on-surface">Artefacts</h3>
                  </div>

                  {studioLoading ? (
                    <div className="px-gutter-md py-gutter-lg text-center text-body-md text-light-on-surface-variant">
                      Génération locale en cours…
                    </div>
                  ) : notes.length > 0 ? (
                    <div className="px-gutter-md pb-gutter-lg flex flex-col gap-gutter-sm">
                      {notes.map((n) => (
                        <div key={n.id} className="p-gutter-sm rounded-DEFAULT bg-light-surface-container-lowest border border-light-outline-variant">
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="font-label text-label-sm text-light-on-surface font-semibold">{n.title}</span>
                            <button
                              type="button"
                              aria-label="Supprimer l’artefact"
                              onClick={() => void handleDeleteNote(n.id)}
                              className="text-light-on-surface-variant hover:text-light-error transition-colors"
                            >
                              <span className="material-symbols-outlined text-[16px]">delete</span>
                            </button>
                          </div>
                          <StudioArtifactView
                            kind={n.kind}
                            content={n.content}
                            onJumpPage={(p) => void openPagePreview(p)}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-gutter-md py-gutter-xl flex flex-col items-center text-center gap-gutter-sm">
                      <div className="w-9 h-9 rounded-DEFAULT bg-light-surface-container flex items-center justify-center text-light-on-surface-variant">
                        <span className="material-symbols-outlined text-body-lg" aria-hidden="true">article</span>
                      </div>
                      <p className="font-label text-label-sm text-light-on-surface">Aucun artefact généré pour l’instant</p>
                      <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                        Les artefacts générés dans Studio apparaîtront ici.
                      </p>
                      <button type="button" className="inline-flex items-center gap-1 font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change">
                        <span>Comment créer un document dans Studio</span>
                        <span className="material-symbols-outlined text-body-md" aria-hidden="true">north_east</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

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
              className="w-full max-w-md rounded-xl border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg shadow-xl flex flex-col gap-gutter-md"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-title-md text-light-on-surface">Créer une note</h2>
                <button type="button" onClick={() => setNoteModalOpen(false)} className="text-light-on-surface-variant hover:text-light-on-surface">
                  <span className="material-symbols-outlined text-body-lg">close</span>
                </button>
              </div>
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Titre de la note"
                className="w-full px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-body text-body-md text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
              />
              <textarea
                rows={4}
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Notez une définition, un résumé ou un point clé…"
                className="w-full px-3 py-2 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-body text-body-md text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none resize-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNoteModalOpen(false)}
                  className="px-4 py-1.5 rounded-full border border-light-outline-variant text-label-sm text-light-on-surface hover:bg-light-surface-container"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={!noteBody.trim()}
                  onClick={() => void handleCreateNote()}
                  className="px-4 py-1.5 rounded-full bg-light-primary text-light-on-primary text-label-sm disabled:opacity-50"
                >
                  Enregistrer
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
   ÉCRAN 5 : Paramètres — Lectio (5_parametres.raw.html)
============================================================================ */
type SettingsTabKey =
  | "general"
  | "appearance"
  | "profile"
  | "text-gen"
  | "studio"
  | "resources"
  | "storage"
  | "office"
  | "bug"
  | "about";

function SettingsDialog({
  initialTab = "general",
  chatModel,
  setChatModel,
  availableModels,
  username,
  setUsername,
  theme,
  setTheme,
  capabilities,
  storageStats,
  onPersistSetting,
  close,
}: {
  initialTab?: SettingsTabKey;
  chatModel: string;
  setChatModel: (model: string) => void;
  availableModels: string[];
  username: string;
  setUsername: (name: string) => void;
  theme: "light" | "dark";
  setTheme: (next: "light" | "dark") => void;
  capabilities: { ocrAvailable: boolean; audioStudioAvailable: boolean };
  storageStats: { dataDir: string; totalBytes: number; documentCount: number } | null;
  onPersistSetting: (key: string, value: string) => void;
  close: () => void;
}) {
  const [tab, setTab] = useState<SettingsTabKey>(initialTab);
  const [rowIndices, setRowIndices] = useState<Record<string, number>>({});

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const sections: Record<
    SettingsTabKey,
    {
      title: string;
      desc: string;
      rows: { title: string; desc: string; options: string[]; primary?: boolean; isModel?: boolean }[];
    }
  > = {
    general: {
      title: "Général",
      desc: "Réglez la langue de l’interface, le comportement à l’ouverture et l’affichage automatique des pages citées dans vos cours.",
      rows: [
        { title: "Langue de l’interface", desc: "Français (FR) — interface et résumés de cours", options: ["Français", "English"] },
        { title: "À l’ouverture de Lectio", desc: "Afficher la liste de mes notebooks ou reprendre le dernier cours", options: ["Mes notebooks", "Dernier cours"] },
        { title: "Aperçu automatique de la page citée", desc: "Ouvrir la miniature du PDF dès qu’une citation est sélectionnée", options: ["Activé", "Désactivé"], primary: true },
        { title: "Vérifier les mises à jour", desc: "Contrôle discret une fois par jour sans identifiant envoyé", options: ["Activée", "Désactivée"] },
      ],
    },
    appearance: {
      title: "Apparence",
      desc: "Choisissez le thème visuel de Lectio sur votre poste de travail.",
      rows: [
        {
          title: "Thème de l’application",
          desc: theme === "light" ? "Sauge & Papier (clair)" : "Mode sombre (aperçu)",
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
    "text-gen": {
      title: "Génération de texte",
      desc: "Choisissez le modèle local utilisé par Lectio pour répondre à vos questions et citer les pages de vos cours.",
      rows: [
        { title: "Modèle local actif", desc: "Exécution 100 % locale — citations rapides avec aperçu de page", options: availableModels, primary: true, isModel: true },
        { title: "Longueur des réponses", desc: "Privilégier des synthèses courtes appuyées sur les passages cités", options: ["Concis", "Détaillé"] },
      ],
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
          options: [capabilities.audioStudioAvailable ? "Actif" : "Configurer", "Vérifier"],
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
          options: [capabilities.ocrAvailable ? "Activé" : "Installer"],
        },
      ],
    },
    resources: {
      title: "Ressources",
      desc: "Contrôlez la mémoire vive et l’accélération GPU allouées à Lectio sur votre ordinateur.",
      rows: [
        { title: "Accélération matérielle", desc: "Utilisation automatique du GPU disponible (plafond 6 Go RAM)", options: ["Auto (GPU)", "CPU uniquement"], primary: true },
        { title: "Threads CPU pour l’indexation PDF", desc: "Nombre de cœurs utilisés lors de l’importation de nouveaux cours", options: ["4 cœurs", "8 cœurs", "2 cœurs"] },
      ],
    },
    storage: {
      title: "Stockage",
      desc: "Emplacement local de vos notebooks, PDF indexés et miniatures de pages citées.",
      rows: [
        {
          title: storageStats?.dataDir ?? "~/Documents/Lectio",
          desc: storageStats
            ? `${(storageStats.totalBytes / (1024 * 1024)).toFixed(1)} Mo utilisés (${storageStats.documentCount} PDF indexés)`
            : "Base SQLite locale",
          options: ["Ouvrir", "Dossier ouvert"],
          primary: true,
        },
        { title: "Cache des miniatures de pages", desc: "Accélère l’affichage des pages citées", options: ["Vider", "Vidé (0 Mo)"] },
      ],
    },
    office: {
      title: "Prise en charge d’Office",
      desc: "LibreOffice permet à Lectio d’afficher les pages Word et PowerPoint telles qu’Office les met en page, de mettre de vrais totaux dans les classeurs qu’il crée et de convertir des documents en PDF. C’est facultatif et gratuit, et rien n’est téléchargé avant que vous l’activiez.",
      rows: [
        { title: "Module LibreOffice local", desc: "Non installé — environ 340 Mo hors-ligne", options: ["Activer", "Activé"], primary: true },
      ],
    },
    bug: {
      title: "Signaler un bug",
      desc: "Exportez un journal technique anonymisé (sans aucun contenu de vos PDF) pour nous aider à corriger un souci.",
      rows: [
        { title: "Journal de diagnostic local", desc: "Dernier contrôle : aucun avertissement détecté", options: ["Exporter", "Exporté"], primary: true },
      ],
    },
    about: {
      title: "À propos",
      desc: "Lectio — votre carnet de cours IA local, conçu pour retrouver et vérifier chaque passage cité dans vos PDF.",
      rows: [
        { title: "Lectio Desktop v1.0.0", desc: "Licence locale • Tous vos documents restent sur votre appareil", options: ["Vérifier", "À jour"], primary: true },
      ],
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
      group: "Modèles & Studio",
      items: [
        { id: "text-gen", icon: "chat", label: "Gén. de texte" },
        { id: "studio", icon: "tune", label: "Studio" },
      ],
    },
    {
      group: "Système",
      items: [
        { id: "resources", icon: "memory", label: "Ressources" },
        { id: "storage", icon: "hard_drive", label: "Stockage" },
        { id: "office", icon: "description", label: "Office" },
      ],
    },
    {
      group: "Application",
      items: [
        { id: "bug", icon: "bug_report", label: "Signaler un bug" },
        { id: "about", icon: "info", label: "À propos" },
      ],
    },
  ];

  const activeSection = sections[tab];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-40 flex items-center justify-center p-gutter-xl"
    >
      <div onClick={close} aria-hidden="true" className="fixed inset-0 bg-light-on-surface/20 backdrop-blur-sm" />

      <motion.main
        initial={{ opacity: 0, scale: 0.97, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 10 }}
        transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-section-title"
        className="relative z-10 w-full max-w-4xl min-h-[640px] bg-light-surface-container-lowest rounded-xl border border-light-outline-variant/80 shadow-2xl overflow-hidden flex"
      >
        <aside className="w-60 shrink-0 bg-light-surface-container-low border-r border-light-outline-variant/60 p-gutter-md flex flex-col gap-gutter-md nav-scroll overflow-y-auto">
          {navGroups.map((g) => (
            <section key={g.group}>
              <h2 className="text-label-sm text-light-on-surface-variant px-2.5 mb-1.5">{g.group}</h2>
              <nav className="flex flex-col gap-0.5">
                {g.items.map((item) => {
                  const selected = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      aria-current={selected ? "page" : undefined}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-DEFAULT text-body-md transition-colors duration-state-change text-left ${
                        selected
                          ? "font-medium bg-light-surface-container text-light-on-surface"
                          : "text-light-on-surface hover:bg-light-surface-container"
                      }`}
                    >
                      <span className={`material-symbols-outlined text-[18px] ${selected ? "text-light-on-surface" : "text-light-on-surface-variant"}`}>
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </section>
          ))}
        </aside>

        <section className="flex-1 bg-light-surface-container-lowest p-gutter-xl relative flex flex-col">
          <button
            type="button"
            onClick={close}
            aria-label="Fermer les paramètres"
            className="absolute top-gutter-md right-gutter-md w-8 h-8 rounded-DEFAULT flex items-center justify-center text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>

          <div className="pt-gutter-sm pr-gutter-md flex flex-col gap-gutter-lg max-w-2xl">
            <header className="space-y-1.5">
              <h1 id="settings-section-title" className="font-headline text-title-md text-light-on-surface">
                {activeSection.title}
              </h1>
              <p className="text-body-md text-light-on-surface-variant leading-relaxed">
                {activeSection.desc}
              </p>
            </header>

            <div className="flex flex-col gap-gutter-sm">
              {tab === "profile" && (
                <div className="bg-light-surface-container-low rounded-md p-gutter-md flex flex-col gap-2 border border-light-outline-variant/50">
                  <label htmlFor="settings-username" className="text-label-lg text-light-on-surface">
                    Nom ou pseudonyme
                  </label>
                  <input
                    id="settings-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Ex. Euloge"
                    className="w-full px-3 py-2 rounded-DEFAULT bg-light-surface-container-lowest border border-light-outline-variant font-body text-body-md text-light-on-surface focus:border-light-primary focus:ring-0 focus:outline-none"
                  />
                </div>
              )}

              {activeSection.rows.map((row, idx) => {
                const key = `${tab}-${idx}`;
                const currentIdx = rowIndices[key] ?? 0;
                const label = row.isModel
                  ? chatModel
                  : tab === "appearance" && idx === 0
                    ? theme === "light"
                      ? "Clair"
                      : "Sombre"
                    : row.options[currentIdx];

                return (
                  <div
                    key={row.title}
                    className="bg-light-surface-container-low rounded-md p-gutter-md flex items-center justify-between gap-gutter-md border border-light-outline-variant/50"
                  >
                    <div className="space-y-0.5">
                      <p className="text-label-lg text-light-on-surface">{row.title}</p>
                      <p className="text-body-md text-light-on-surface-variant">{row.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const next = (currentIdx + 1) % row.options.length;
                        setRowIndices((prev) => ({ ...prev, [key]: next }));
                        onPersistSetting(`pref_${key}`, row.options[next]);
                        if (row.isModel) {
                          setChatModel(row.options[next]);
                        } else if (tab === "appearance" && idx === 0) {
                          setTheme(theme === "light" ? "dark" : "light");
                        }
                      }}
                      className={
                        row.primary
                          ? "px-4 py-1.5 rounded-full bg-light-primary text-light-on-primary text-label-sm hover:bg-light-primary-container transition-colors duration-state-change shrink-0"
                          : "px-3.5 py-1.5 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change shrink-0"
                      }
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

export default App;
