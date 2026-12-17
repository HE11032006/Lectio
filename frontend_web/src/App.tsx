import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState } from "react";
import { SageShaderBg } from "./components/SageShaderBg";
import "./App.css";

type View = "welcome" | "setup" | "library" | "workspace";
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

const STITCH_DEMO_NOTEBOOKS = [
  { title: "Algorithmique et Structures L2", meta: "18 juil. 2026 · 3 sources", icon: "account_tree" },
  { title: "Réseaux et Routage Statique", meta: "21 juin 2026 · 2 sources", icon: "lan" },
  { title: "Droit des Obligations — S1", meta: "19 juin 2026 · 5 sources", icon: "balance" },
  { title: "Analyse Statistique des Données", meta: "10 juin 2026 · 8 sources", icon: "bar_chart" },
  { title: "Bases de Données Relationnelles", meta: "28 mai 2026 · 4 sources", icon: "database" },
  { title: "Biologie Cellulaire et Génétique", meta: "22 mai 2026 · 6 sources", icon: "biotech" },
  { title: "Architecture des Ordinateurs", meta: "24 avr. 2026 · 5 sources", icon: "memory" },
  { title: "Systèmes d’Exploitation Linux", meta: "07 mars 2026 · 3 sources", icon: "terminal" },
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

function WindowControls({ withDivider = false }: { withDivider?: boolean }) {
  return (
    <div
      className={`flex items-center gap-gutter-xs ${withDivider ? "pl-gutter-sm border-l border-light-outline-variant" : ""}`}
      aria-label="Contrôles de la fenêtre"
    >
      <button
        type="button"
        aria-label="Réduire la fenêtre"
        className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary transition-colors duration-state-change ease-state-change"
      >
        <span className="material-symbols-outlined text-body-md" aria-hidden="true">remove</span>
      </button>
      <button
        type="button"
        aria-label="Agrandir la fenêtre"
        className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary transition-colors duration-state-change ease-state-change"
      >
        <span className="material-symbols-outlined text-body-md" aria-hidden="true">crop_square</span>
      </button>
      <button
        type="button"
        aria-label="Fermer la fenêtre"
        className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-light-primary transition-colors duration-state-change ease-state-change"
      >
        <span className="material-symbols-outlined text-body-md" aria-hidden="true">close</span>
      </button>
    </div>
  );
}

function App() {
  const [view, setView] = useState<View>(() =>
    window.localStorage.getItem("lectio_welcome_seen") ? "library" : "welcome"
  );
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
          onFinish={() => {
            window.localStorage.setItem("lectio_welcome_seen", "1");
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
          openSettings={() => setSettingsOpen(true)}
          onReplayWelcome={() => setView("welcome")}
          onNewNotebook={() => void handleImportPdf()}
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
        <div className="absolute top-gutter-sm right-gutter-md">
          <WindowControls />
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
   ÉCRAN 2 : Configuration initiale (2_config_init.raw.html)
============================================================================ */
function InitialSetupScreen({ onFinish }: { onFinish: () => void }) {
  const [modelMode, setModelMode] = useState<"Rapide" | "Équilibré">("Équilibré");
  const [previews, setPreviews] = useState<boolean>(true);
  const [updates, setUpdates] = useState<boolean>(true);
  const [telemetry, setTelemetry] = useState<boolean>(false);

  const activeBtn =
    "px-3.5 py-1.5 rounded-sm font-label text-label-sm bg-light-primary text-light-on-primary transition-colors duration-state-change ease-state-change";
  const idleBtn =
    "px-3.5 py-1.5 rounded-sm font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors duration-state-change ease-state-change";

  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col justify-between shader-fallback-sage-subtle">
      <SageShaderBg />
      <div
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0"
        style={{
          background:
            "radial-gradient(60% 54% at 50% 50%, rgba(246, 247, 244, 0.72) 0%, rgba(246, 247, 244, 0.28) 65%, rgba(246, 247, 244, 0) 100%)",
        }}
      />

      <header className="relative z-10 w-full flex flex-col items-center justify-center pt-gutter-xl px-page-margin gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <LectioBrandMark size={28} />
          <span className="font-headline text-headline-md text-light-on-surface tracking-tight">Lectio</span>
        </div>
        <div className="w-24 h-1 rounded-full bg-light-primary" aria-hidden="true" />
        <div className="absolute top-gutter-sm right-gutter-md">
          <WindowControls />
        </div>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-page-margin py-gutter-xl">
        <section
          aria-labelledby="setup-heading"
          className="w-full max-w-2xl bg-light-surface-container-lowest border border-light-outline-variant rounded-lg overflow-hidden"
        >
          <div className="px-gutter-xl pt-gutter-xl pb-gutter-lg border-b border-light-outline-variant">
            <h1 id="setup-heading" className="font-headline text-headline-md text-light-on-surface mb-gutter-xs">
              Configuration en une étape
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant text-pretty max-w-prose">
              Réglez vos préférences de confidentialité et votre environnement local avant d’importer
              vos cours. Chaque option reste modifiable plus tard dans Paramètres.
            </p>
          </div>

          <div className="divide-y divide-light-outline-variant px-gutter-xl">
            <div className="py-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex items-start gap-gutter-md min-w-0">
                <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0" aria-hidden="true">folder_open</span>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-lg text-light-on-surface">Dossier local des cours PDF</span>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Emplacement sur votre ordinateur où Lectio conserve et indexe vos supports.
                  </p>
                  <span className="inline-flex items-center w-fit px-2.5 py-1 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant font-mono text-mono-xs text-light-on-surface">
                    ~/Documents/Lectio/Cours
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="shrink-0 inline-flex items-center justify-center px-3.5 py-1.5 rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change ease-state-change"
              >
                Changer
              </button>
            </div>

            <div className="py-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex items-start gap-gutter-md min-w-0">
                <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0" aria-hidden="true">memory</span>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-lg text-light-on-surface">Modèle d’IA hors ligne</span>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Exécuté localement pour retrouver les passages pertinents et rédiger les réponses.
                  </p>
                </div>
              </div>
              <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5" role="group">
                <button type="button" onClick={() => setModelMode("Rapide")} className={modelMode === "Rapide" ? activeBtn : idleBtn}>Rapide</button>
                <button type="button" onClick={() => setModelMode("Équilibré")} className={modelMode === "Équilibré" ? activeBtn : idleBtn}>Équilibré</button>
              </div>
            </div>

            <div className="py-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex items-start gap-gutter-md min-w-0">
                <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0" aria-hidden="true">auto_stories</span>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-lg text-light-on-surface">Aperçus visuels des pages citées</span>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Prépare les miniatures haute netteté de chaque page PDF dès l’importation.
                  </p>
                </div>
              </div>
              <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5" role="group">
                <button type="button" onClick={() => setPreviews(true)} className={previews ? activeBtn : idleBtn}>Oui</button>
                <button type="button" onClick={() => setPreviews(false)} className={!previews ? activeBtn : idleBtn}>Non</button>
              </div>
            </div>

            <div className="py-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex items-start gap-gutter-md min-w-0">
                <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0" aria-hidden="true">sync</span>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-lg text-light-on-surface">Rechercher les mises à jour</span>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Vérifie une fois par jour si une version plus récente existe. Aucun identifiant envoyé.
                  </p>
                </div>
              </div>
              <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5" role="group">
                <button type="button" onClick={() => setUpdates(true)} className={updates ? activeBtn : idleBtn}>Oui</button>
                <button type="button" onClick={() => setUpdates(false)} className={!updates ? activeBtn : idleBtn}>Non</button>
              </div>
            </div>

            <div className="py-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex items-start gap-gutter-md min-w-0">
                <span className="material-symbols-outlined text-body-lg text-light-on-surface-variant mt-0.5 shrink-0" aria-hidden="true">bar_chart</span>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-lg text-light-on-surface">Partager des statistiques d’utilisation</span>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Compteur anonyme d’ouverture de l’app. Jamais vos cours PDF, vos questions ni un identifiant.
                  </p>
                </div>
              </div>
              <div className="shrink-0 inline-flex rounded-DEFAULT border border-light-outline-variant bg-light-surface-container-low p-0.5" role="group">
                <button type="button" onClick={() => setTelemetry(true)} className={telemetry ? activeBtn : idleBtn}>Oui</button>
                <button type="button" onClick={() => setTelemetry(false)} className={!telemetry ? activeBtn : idleBtn}>Non</button>
              </div>
            </div>
          </div>

          <div className="px-gutter-xl py-gutter-md bg-light-surface-container-low border-t border-light-outline-variant flex items-center justify-between gap-gutter-md">
            <span className="font-body text-body-md text-light-on-surface-variant">
              Tout reste stocké localement sur votre machine.
            </span>
            <button
              type="button"
              onClick={onFinish}
              className="shrink-0 inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-light-primary text-light-on-primary hover:bg-light-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary active:scale-95 transition-colors duration-state-change ease-state-change"
            >
              <span className="font-label text-label-lg">Terminer la configuration</span>
              <span className="material-symbols-outlined text-body-lg" aria-hidden="true">chevron_right</span>
            </button>
          </div>
        </section>
      </main>

      <footer className="relative z-10 h-8" aria-hidden="true" />
    </div>
  );
}

/* ============================================================================
   ÉCRAN 3 : Mes notebooks — Lectio (3_notebooks.raw.html)
============================================================================ */
function NotebooksScreen({
  documents,
  filter,
  layout,
  setFilter,
  setLayout,
  openSettings,
  onReplayWelcome,
  onNewNotebook,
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
  openDocument: (doc: LibraryDocument | null) => void;
}) {
  const cards = useMemo(() => {
    const base =
      documents.length > 0
        ? documents.map((doc) => ({
            key: String(doc.id),
            title: doc.title,
            meta: `${doc.pageCount} pages · document local`,
            icon: "picture_as_pdf",
            doc,
          }))
        : STITCH_DEMO_NOTEBOOKS.map((n, i) => ({
            key: `demo-${i}`,
            title: n.title,
            meta: n.meta,
            icon: n.icon,
            doc: null as LibraryDocument | null,
          }));
    return base.filter((c) => c.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  }, [documents, filter]);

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

          <WindowControls withDivider />
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-page-margin py-gutter-xl flex flex-col gap-gutter-lg">
        <div className="flex items-center justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-sm">
            <h1 className="font-headline text-headline-md text-light-on-surface">Mes notebooks</h1>
            <button
              type="button"
              aria-label="Trier les notebooks"
              className="inline-flex items-center justify-center w-9 h-9 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
            >
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">sort</span>
            </button>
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

        <div className={layout === "grid" ? "grid grid-cols-4 gap-gutter-md items-stretch" : "flex flex-col gap-gutter-sm"}>
          {cards.map((card) => (
            <article
              key={card.key}
              onClick={() => openDocument(card.doc)}
              onKeyDown={(e) => {
                if (e.key === "Enter") openDocument(card.doc);
              }}
              role="button"
              tabIndex={0}
              className={
                layout === "grid"
                  ? "group h-full bg-light-surface-container-lowest border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col justify-between gap-gutter-lg hover:bg-light-surface-container-low transition-colors duration-state-change ease-state-change cursor-pointer"
                  : "group bg-light-surface-container-lowest border border-light-outline-variant rounded-lg px-gutter-lg py-gutter-md flex items-center justify-between gap-gutter-md hover:bg-light-surface-container-low transition-colors duration-state-change ease-state-change cursor-pointer"
              }
            >
              <div className={layout === "grid" ? "flex items-start justify-between gap-gutter-sm" : "flex items-center gap-gutter-md order-2"}>
                <div className="w-10 h-10 rounded-DEFAULT bg-light-surface-container flex items-center justify-center text-light-on-surface shrink-0">
                  <span className="material-symbols-outlined text-body-lg" aria-hidden="true">{card.icon}</span>
                </div>
                <button
                  type="button"
                  aria-label="Options du notebook"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
                >
                  <span className="material-symbols-outlined text-body-md" aria-hidden="true">more_vert</span>
                </button>
              </div>
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <h2 className="font-title text-title-md text-light-on-surface truncate">{card.title}</h2>
                <p className="font-mono text-mono-xs text-light-on-surface-variant tabular-nums">{card.meta}</p>
              </div>
            </article>
          ))}
        </div>
      </main>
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
  const [slashOpen, setSlashOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [loading, setLoading] = useState(false);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [studioLoading, setStudioLoading] = useState(false);
  const [previewPage, setPreviewPage] = useState<{ pageNo: number; src: string | null } | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    activeDoc ? [activeDoc.id] : documents.map((d) => d.id)
  );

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

  const handleSend = async () => {
    const trimmed = question.trim();
    if (!trimmed || !isTauri() || selectedIds.length === 0 || sessionId === null || loading) return;
    setLoading(true);
    setStreamingText("");
    setQuestion("");
    setSlashOpen(false);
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

  const openPagePreview = async (pageNo: number) => {
    const targetDocId = activeDoc?.id ?? selectedIds[0];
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

  const studioTiles: { icon: string; label: string; action?: "quiz" | "report" | "mindmap" }[] = [
    { icon: "markdown", label: "Markdown" },
    { icon: "description", label: "Word" },
    { icon: "slideshow", label: "Présentation" },
    { icon: "table_chart", label: "Tableur" },
    { icon: "web", label: "Page web" },
    { icon: "picture_as_pdf", label: "PDF" },
    { icon: "account_tree", label: "Carte mentale", action: "mindmap" },
    { icon: "style", label: "Fiches", action: "report" },
    { icon: "quiz", label: "Quiz", action: "quiz" },
    { icon: "podcasts", label: "Podcast" },
    { icon: "image", label: "Image" },
    { icon: "auto_awesome_mosaic", label: "BD" },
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
          <WindowControls />
        </div>
      </header>

      {/* Main 3-Column Desktop Workspace */}
      <div className="relative z-10 flex-1 flex min-w-0">
        {/* 1. Left Sidebar: Sources Panel */}
        {leftOpen && (
          <aside aria-label="Sources du notebook" className="w-96 shrink-0 bg-light-surface-container-low/75 backdrop-blur-sm border-r border-light-outline-variant flex flex-col justify-between">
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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change ease-state-change"
                  >
                    <span className="material-symbols-outlined text-body-md" aria-hidden="true">add</span>
                    <span>Nouveau chat</span>
                  </button>
                </div>

                <ul className="px-gutter-sm py-gutter-xs flex flex-col gap-0.5" aria-label="Historique des chats">
                  {sessions.length > 0 ? (
                    sessions.map((s) => (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => setSessionId(s.id)}
                          className={`w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT transition-colors duration-state-change ease-state-change ${
                            s.id === sessionId
                              ? "bg-light-surface-container text-light-on-surface"
                              : "text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface"
                          }`}
                        >
                          <span className="material-symbols-outlined text-body-md shrink-0" aria-hidden="true">chat_bubble_outline</span>
                          <span className="font-body text-body-md truncate">{s.title}</span>
                        </button>
                      </li>
                    ))
                  ) : (
                    <>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT bg-light-surface-container text-light-on-surface">
                          <span className="material-symbols-outlined text-body-md shrink-0">chat_bubble_outline</span>
                          <span className="font-body text-body-md truncate">Salut</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <span className="material-symbols-outlined text-body-md shrink-0">chat_bubble_outline</span>
                          <span className="font-body text-body-md truncate">Complexité des arbres AVL</span>
                        </button>
                      </li>
                      <li>
                        <button type="button" className="w-full flex items-center gap-gutter-sm px-gutter-sm py-2 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface">
                          <span className="material-symbols-outlined text-body-md shrink-0">chat_bubble_outline</span>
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
                onClick={openSettings}
                className="inline-flex items-center gap-gutter-xs px-gutter-sm py-1.5 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              >
                <span className="material-symbols-outlined text-body-lg" aria-hidden="true">settings</span>
                <span className="font-label text-label-sm">Paramètres</span>
              </button>
            </div>
          </aside>
        )}

        {/* 2. Center Main Chat Pane */}
        <main className="flex-1 min-w-0 bg-light-surface-container-lowest/85 backdrop-blur-sm flex flex-col justify-between">
          <div className="px-gutter-lg pt-gutter-md pb-gutter-sm flex items-center justify-between gap-gutter-md">
            <button type="button" className="inline-flex items-center gap-gutter-xs text-light-on-surface hover:text-light-primary transition-colors duration-state-change ease-state-change">
              <span className="font-label text-label-lg">{activeDoc ? activeDoc.title : "Complexité des arbres AVL"}</span>
              <span className="material-symbols-outlined text-body-md text-light-on-surface-variant" aria-hidden="true">expand_more</span>
            </button>

            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-light-surface-container-low border border-light-outline-variant font-label text-label-sm text-light-on-surface-variant">
              <span className="material-symbols-outlined text-body-md" aria-hidden="true">lock</span>
              <span>Local</span>
            </span>
          </div>

          <div className="flex-1 px-gutter-xl py-gutter-lg flex flex-col gap-gutter-xl max-w-2xl w-full mx-auto overflow-y-auto">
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
                              onClick={() => void openPagePreview(cit.pageNo)}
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

          {/* Bottom Question Composer */}
          <div className="px-gutter-xl pb-gutter-md pt-gutter-sm max-w-2xl w-full mx-auto relative">
            {slashOpen && (
              <div className="absolute bottom-full left-gutter-xl right-gutter-xl mb-2 rounded-lg border border-light-outline-variant bg-light-surface-container-lowest shadow-lg p-1.5 z-20" role="menu">
                <div className="px-2.5 py-1 flex items-center justify-between">
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">Commandes locales</span>
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">Échap pour fermer</span>
                </div>
                {[
                  { cmd: "/résumer ", label: "Synthétiser les pages sélectionnées", tag: "PDF" },
                  { cmd: "/citer ", label: "Extraire la preuve exacte avec numéro de page", tag: "Source" },
                  { cmd: "/quiz ", label: "Générer 3 questions d’entraînement", tag: "Révision" },
                ].map((item) => (
                  <button
                    key={item.cmd}
                    type="button"
                    onClick={() => {
                      setQuestion(item.cmd);
                      setSlashOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-DEFAULT hover:bg-light-surface-container text-left"
                  >
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-mono-xs text-light-primary font-medium">{item.cmd}</span>
                      <span className="font-body text-body-md text-light-on-surface">{item.label}</span>
                    </span>
                    <span className="font-mono text-mono-xs text-light-on-surface-variant">{item.tag}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-light-outline-variant/90 bg-light-surface-container-lowest/95 backdrop-blur-md shadow-sm focus-within:border-light-primary focus-within:shadow-md transition-all duration-state-change ease-state-change">
              <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-light-surface-container-low border border-light-outline-variant/80 font-label text-label-sm text-light-on-surface">
                    <span className="material-symbols-outlined text-[15px] text-light-primary" aria-hidden="true">description</span>
                    <span>{sourceCount} sources</span>
                  </span>
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">Tapez / pour une commande</span>
                </div>
                <span className="font-mono text-mono-xs text-light-on-surface-variant tabular-nums">100 % local</span>
              </div>

              <div className="px-3.5 py-1.5">
                <textarea
                  rows={2}
                  value={question}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuestion(val);
                    setSlashOpen(val === "/");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setSlashOpen(false);
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                  aria-label="Posez une question sur vos cours PDF"
                  placeholder="Posez une question sur vos cours PDF, ou tapez / pour une commande…"
                  className="w-full resize-none border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0 focus:outline-none leading-relaxed"
                />
              </div>

              <div className="px-2.5 pb-2.5 pt-1.5 flex items-center justify-between gap-1.5 border-t border-light-outline-variant/40">
                <div className="flex items-center gap-1 min-w-0">
                  <button type="button" onClick={onImportPdf} aria-label="Ajouter un PDF" className="inline-flex items-center justify-center w-7 h-7 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface shrink-0">
                    <span className="material-symbols-outlined text-body-md">add</span>
                  </button>
                  <button type="button" onClick={() => setSlashOpen((v) => !v)} aria-label="Commandes slash" className="inline-flex items-center justify-center w-7 h-7 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface font-mono text-mono-xs font-medium shrink-0">
                    /
                  </button>
                  <span className="h-4 w-px bg-light-outline-variant/70 mx-0.5 shrink-0" aria-hidden="true" />
                  <button type="button" className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface whitespace-nowrap shrink-0">
                    <span className="material-symbols-outlined text-[14px]">chat_bubble_outline</span>
                    <span>Basique (Q&amp;R)</span>
                    <span className="material-symbols-outlined text-[14px]">expand_more</span>
                  </button>
                  <button type="button" onClick={openSettings} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-light-surface-container-low hover:bg-light-surface-container font-mono text-mono-xs text-light-on-surface-variant hover:text-light-on-surface whitespace-nowrap shrink-0">
                    <span>{chatModel}</span>
                    <span className="material-symbols-outlined text-[14px]">expand_more</span>
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button type="button" aria-label="Dicter la question" className="inline-flex items-center justify-center w-7 h-7 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface shrink-0">
                    <span className="material-symbols-outlined text-body-md">mic</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    aria-label="Envoyer la question"
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-state-change ease-state-change shrink-0"
                  >
                    <span className="material-symbols-outlined text-body-md">arrow_upward</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-1.5 px-1 flex items-center justify-between gap-gutter-sm">
              <span className="font-label text-label-sm text-light-on-surface-variant truncate">
                Lectio répond uniquement depuis vos PDF locaux.
              </span>
              <span className="font-mono text-mono-xs text-light-on-surface-variant whitespace-nowrap shrink-0">
                Entrée ↵
              </span>
            </div>
          </div>
        </main>

        {/* 3. Right Panel: Studio & Visual Preview */}
        {rightOpen && (
          <aside aria-label="Studio et aperçu des sources" className="w-96 shrink-0 bg-light-surface-container-low/75 backdrop-blur-sm border-l border-light-outline-variant flex flex-col">
            {previewPage ? (
              <div className="flex-1 flex flex-col justify-between">
                <div className="flex flex-col">
                  <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant flex items-center justify-between gap-gutter-sm">
                    <h2 className="font-headline text-title-md text-light-on-surface truncate">Aperçu de la page citée</h2>
                    <button
                      type="button"
                      onClick={() => setPreviewPage(null)}
                      aria-label="Revenir à Studio"
                      className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface shrink-0"
                    >
                      <span className="material-symbols-outlined text-body-md">close</span>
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
                  <div className="p-gutter-md overflow-y-auto">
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
                        if (tile.action) void runStudio(tile.action);
                      }}
                      className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-DEFAULT bg-light-surface-container-lowest border border-light-outline-variant hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
                    >
                      <span className="material-symbols-outlined text-body-lg text-light-on-surface" aria-hidden="true">{tile.icon}</span>
                      <span className="font-label text-label-sm text-light-on-surface">{tile.label}</span>
                    </button>
                  ))}
                </div>

                <div className="mt-gutter-lg px-gutter-md pb-gutter-sm">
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
                        <div className="font-label text-label-sm text-light-on-surface mb-1">{n.title}</div>
                        <div className="font-body text-body-md text-light-on-surface-variant whitespace-pre-wrap">{n.content}</div>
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
          </aside>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   ÉCRAN 5 : Paramètres — Lectio (5_parametres.raw.html)
============================================================================ */
type SettingsTabKey = "general" | "text-gen" | "resources" | "storage" | "office" | "bug" | "about";

function SettingsDialog({
  chatModel,
  setChatModel,
  close,
}: {
  chatModel: string;
  setChatModel: (model: string) => void;
  close: () => void;
}) {
  const [tab, setTab] = useState<SettingsTabKey>("general");
  const [rowIndices, setRowIndices] = useState<Record<string, number>>({});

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
    "text-gen": {
      title: "Génération de texte",
      desc: "Choisissez le modèle local utilisé par Lectio pour répondre à vos questions et citer les pages de vos cours.",
      rows: [
        { title: "Modèle local actif", desc: "Exécution 100 % locale — citations rapides avec aperçu de page", options: ["qwen2.5:3b", "qwen2.5:7b", "gemma2:9b"], primary: true, isModel: true },
        { title: "Longueur des réponses", desc: "Privilégier des synthèses courtes appuyées sur les passages cités", options: ["Concis", "Détaillé"] },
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
        { title: "~/Documents/Lectio", desc: "1,4 Go utilisés sur le disque local (18 PDF indexés)", options: ["Ouvrir", "Dossier ouvert"], primary: true },
        { title: "Cache des miniatures de pages", desc: "210 Mo — accélère l’affichage des pages citées", options: ["Vider", "Vidé (0 Mo)"] },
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
    { group: "Paramètres", items: [{ id: "general", icon: "settings", label: "Général" }] },
    { group: "Modèles", items: [{ id: "text-gen", icon: "chat", label: "Gén. de texte" }] },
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
    <div className="fixed inset-0 z-40 flex items-center justify-center p-gutter-xl">
      <div onClick={close} aria-hidden="true" className="fixed inset-0 bg-light-on-surface/20 backdrop-blur-sm" />

      <main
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
              {activeSection.rows.map((row, idx) => {
                const key = `${tab}-${idx}`;
                const currentIdx = rowIndices[key] ?? 0;
                const label = row.isModel ? chatModel : row.options[currentIdx];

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
                        if (row.isModel) {
                          setChatModel(row.options[next]);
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
      </main>
    </div>
  );
}

export default App;
