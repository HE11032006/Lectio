(function () {
  function codeBlock(code) {
    const escaped = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return (
      '<div class="relative rounded-md border border-card-border bg-dark-surface-container-lowest px-gutter-md py-gutter-md">' +
      '<pre class="font-code text-code-sm text-hero-paper-light overflow-x-auto pr-gutter-xl"><code>' +
      escaped +
      "</code></pre>" +
      '<button type="button" data-copy-code="' +
      escaped.replace(/"/g, "&quot;") +
      '" aria-label="Copier le code" class="copy-code-btn absolute top-gutter-sm right-gutter-sm inline-flex items-center justify-center w-8 h-8 rounded-sm text-dark-on-surface-variant hover:bg-dark-surface-container-high hover:text-hero-paper-light">' +
      '<span class="material-symbols-outlined text-[16px]" aria-hidden="true">content_copy</span></button></div>'
    );
  }

  const SETS = {
    app: {
      label: "Lectio (l’app)",
      groups: [
        {
          title: "Utiliser Lectio",
          items: [
            { id: "overview", icon: "menu_book", label: "Qu’est-ce que Lectio" },
            { id: "use", icon: "picture_as_pdf", label: "Importer un PDF" },
            { id: "chat", icon: "chat", label: "Poser une question" },
            { id: "studio", icon: "auto_awesome", label: "Notes, quiz, fiches" },
            { id: "privacy", icon: "lock", label: "Tes fichiers" },
          ],
        },
      ],
    },
    dev: {
      label: "Compiler et CLI",
      groups: [
        {
          title: "Depuis le code",
          items: [
            { id: "build", icon: "download", label: "Compiler l’app" },
            { id: "cli", icon: "terminal", label: "textocr-cli" },
            { id: "architecture", icon: "folder", label: "Dossiers du dépôt" },
          ],
        },
      ],
    },
  };

  const DOC_PAGES = {
    overview: {
      set: "app",
      title: "Qu’est-ce que Lectio",
      subtitle: "Une app Windows pour réviser tes PDF chez toi.",
      toc: [
        { id: "sec-quoi", label: "À quoi ça sert" },
        { id: "sec-besoin", label: "Ce qu’il te faut" },
      ],
      markdown:
        "Lectio est une application Windows. Tu importes un PDF, tu poses une question, tu vois la page. Tes fichiers restent sur l’ordinateur. Pour le chat, installe Ollama à part.",
      html: `
        <h2 id="sec-quoi" class="font-headline text-headline-sm text-hero-paper-light">À quoi ça sert</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Tu ouvres Lectio, tu mets un cours en PDF dans un notebook, tu poses une question. La réponse montre un numéro de page. Un clic ouvre cette page dans l’aperçu.</p>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Tu peux aussi en faire des notes, un quiz, des fiches ou un fichier audio, toujours sur la machine.</p>
        <h2 id="sec-besoin" class="font-headline text-headline-sm text-hero-paper-light">Ce qu’il te faut</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Windows. Pour chercher dans le texte, l’app suffit. Pour des réponses rédigées, installe Ollama et un modèle (par exemple qwen2.5:3b). Lectio le détecte. S’il n’est pas là, un bandeau l’indique. Rien n’est envoyé sur Internet.</p>
      `,
    },
    use: {
      set: "app",
      title: "Importer un PDF",
      subtitle: "Un fichier, un notebook, une bibliothèque locale.",
      toc: [
        { id: "sec-import", label: "Comment importer" },
        { id: "sec-dossiers", label: "Dossiers" },
      ],
      markdown:
        "Glisse un PDF dans Lectio. Le fichier est copié dans ta bibliothèque. Rien n’apparaît tant que l’extraction n’a pas réussi. Tu peux annuler. PDF seulement.",
      html: `
        <h2 id="sec-import" class="font-headline text-headline-sm text-hero-paper-light">Comment importer</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Choisis un notebook, puis un PDF. Lectio vérifie que c’est bien un PDF, en fait une copie, extrait le texte. Si tu annules, le document n’est pas ajouté. Le même fichier importé deux fois n’est pas recopié.</p>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Word, pages web, images : pas encore. PDF seulement.</p>
        <h2 id="sec-dossiers" class="font-headline text-headline-sm text-hero-paper-light">Dossiers</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Tu ranges tes notebooks dans des dossiers, y compris des sous-dossiers. Tu peux glisser un PDF d’un dossier à l’autre. Tout ça vit dans le dossier bibliothèque sur ton disque.</p>
      `,
    },
    chat: {
      set: "app",
      title: "Poser une question",
      subtitle: "La réponse vient du PDF, avec le numéro de page.",
      toc: [
        { id: "sec-question", label: "Dans le chat" },
        { id: "sec-ollama", label: "Ollama" },
      ],
      markdown:
        "Tu poses une question sur le document ouvert. Lectio cherche dans le texte, puis Ollama rédige. Chaque citation ouvre la page. Sans Ollama, l’import et la recherche restent possibles.",
      html: `
        <h2 id="sec-question" class="font-headline text-headline-sm text-hero-paper-light">Dans le chat</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Écris ta question. Lectio cherche d’abord les passages du cours (mots exacts et sens), puis rédige à partir de ça. Clique une citation : l’aperçu va à cette page. Si le cours ne dit pas assez, tu le vois.</p>
        <h2 id="sec-ollama" class="font-headline text-headline-sm text-hero-paper-light">Ollama</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Ollama tourne en local (127.0.0.1). Lectio ne l’installe pas. Tu le télécharges sur le site officiel, tu prends un modèle, tu relances Lectio. La dictée et l’OCR n’apparaissent que si Whisper ou Tesseract sont déjà sur le PC.</p>
      `,
    },
    studio: {
      set: "app",
      title: "Notes, quiz, fiches",
      subtitle: "Le même PDF, d’autres formats, toujours local.",
      toc: [
        { id: "sec-studio", label: "Dans le Studio" },
        { id: "sec-export", label: "Exporter" },
      ],
      markdown:
        "Le Studio produit notes, QCM, fiches recto-verso et carte mentale. Export Word, PDF A4, ou audio Windows.",
      html: `
        <h2 id="sec-studio" class="font-headline text-headline-sm text-hero-paper-light">Dans le Studio</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Une fois le PDF indexé, tu ouvres le Studio à droite. Notes pour une synthèse. Quiz pour un QCM dont les réponses pointent vers une page. Fiches recto-verso. Carte mentale pour l’arborescence du cours.</p>
        <h2 id="sec-export" class="font-headline text-headline-sm text-hero-paper-light">Exporter</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Word, PDF A4, et sur Windows un fichier audio. Rien ne part sur un serveur. Tu retrouves les fichiers dans tes artefacts, dans Lectio.</p>
      `,
    },
    privacy: {
      set: "app",
      title: "Tes fichiers",
      subtitle: "Pas de compte. Un dossier. Tu le supprimes, c’est fini.",
      toc: [
        { id: "sec-ou", label: "Où c’est stocké" },
        { id: "sec-web", label: "Internet" },
      ],
      markdown:
        "PDF, index et chats restent dans le dossier bibliothèque. Pas de compte Lectio. Le bouton Web ne part pas sur Internet.",
      html: `
        <h2 id="sec-ou" class="font-headline text-headline-sm text-hero-paper-light">Où c’est stocké</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Tout est dans le dossier bibliothèque que tu choisis. PDF, base, historique. Pas de compte. Un export diagnostic n’embarque pas le texte de tes cours.</p>
        <h2 id="sec-web" class="font-headline text-headline-sm text-hero-paper-light">Internet</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Lectio ne poste pas tes extraits. Le chat, s’il y a Ollama, reste sur la machine. Le bouton Web est visible et ne fait rien : pas de recherche en ligne.</p>
      `,
    },
    build: {
      set: "dev",
      title: "Compiler l’app",
      subtitle: "Pour lancer Lectio depuis le dépôt, pas depuis un installeur.",
      toc: [
        { id: "sec-prerequis", label: "Prérequis" },
        { id: "sec-lancer", label: "Lancer" },
        { id: "sec-build", label: "Installeur" },
      ],
      markdown:
        "Windows, Rust 1.85+, Node et npm. Script fetch_bundled_embedder.ps1, puis npm run tauri dev dans frontend_web.",
      html: `
        <h2 id="sec-prerequis" class="font-headline text-headline-sm text-hero-paper-light">Prérequis</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Windows. Rust 1.85 ou plus. Node.js et npm. Ollama seulement si tu veux le chat. Les poids de l’embedder ne sont pas dans git.</p>
        ${codeBlock("git clone https://github.com/HE11032006/RAG-IA.git\ncd RAG-IA\npowershell.exe -File scripts/fetch_bundled_embedder.ps1")}
        <h2 id="sec-lancer" class="font-headline text-headline-sm text-hero-paper-light">Lancer</h2>
        ${codeBlock("cd frontend_web\nnpm install\nnpm run tauri dev")}
        <h2 id="sec-build" class="font-headline text-headline-sm text-hero-paper-light">Installeur</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Quand les poids e5 sont présents, Tauri les copie dans le paquet.</p>
        ${codeBlock("npm run tauri build")}
      `,
    },
    cli: {
      set: "dev",
      title: "textocr-cli",
      subtitle: "Le même moteur que l’app, sans fenêtre.",
      toc: [
        { id: "sec-cli-build", label: "Compiler" },
        { id: "sec-cli-run", label: "Commandes" },
      ],
      markdown:
        "cargo run -p textocr-cli -- base.sqlite list|import|search|settings|models|capabilities",
      html: `
        <h2 id="sec-cli-build" class="font-headline text-headline-sm text-hero-paper-light">Compiler</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">La CLI réutilise core-rag. Utile pour importer un PDF ou lister les modèles sans ouvrir Tauri.</p>
        ${codeBlock("cargo build --release -p textocr-cli")}
        <h2 id="sec-cli-run" class="font-headline text-headline-sm text-hero-paper-light">Commandes</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Le premier argument est le fichier SQLite. Ensuite : list, import, search, settings, reset-onboarding, models, capabilities.</p>
        ${codeBlock("cargo run -p textocr-cli -- bibliotheque.sqlite list\ncargo run -p textocr-cli -- bibliotheque.sqlite import ./cours.pdf\ncargo run -p textocr-cli -- bibliotheque.sqlite search \"fusion RRF\"\ncargo run -p textocr-cli -- bibliotheque.sqlite models")}
      `,
    },
    architecture: {
      set: "dev",
      title: "Dossiers du dépôt",
      subtitle: "Où est l’interface, où est le moteur.",
      toc: [
        { id: "sec-couches", label: "Couches" },
        { id: "sec-web", label: "Site" },
      ],
      markdown:
        "frontend_web/ app React. src-tauri/ shell. crates/core-rag/ moteur. crates/cli/ textocr-cli. frontend_web/web/ ce site.",
      html: `
        <h2 id="sec-couches" class="font-headline text-headline-sm text-hero-paper-light">Couches</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">frontend_web/src : l’interface. frontend_web/src-tauri : fichiers, commandes, chat. crates/core-rag : import PDF, recherche, base. crates/cli : textocr-cli.</p>
        <h2 id="sec-web" class="font-headline text-headline-sm text-hero-paper-light">Site</h2>
        <p class="font-body text-body-md text-dark-on-surface-variant text-pretty">Ce site est dans frontend_web/web/. Il n’est pas l’app Tauri. accueil_page.html et docs_page.html se lient l’un l’autre.</p>
      `,
    },
  };

  const NAV = document.getElementById("sidebar-nav");
  const titleEl = document.getElementById("doc-title");
  const subEl = document.getElementById("doc-subtitle");
  const bodyEl = document.getElementById("doc-body");
  const tocEl = document.getElementById("toc-nav");
  const nextBtn = document.getElementById("next-page-btn");
  const nextTitle = document.getElementById("next-page-title");
  const versionLabel = document.getElementById("version-label");
  const docsMain = document.getElementById("docs-main");

  let currentSet = "app";
  let currentId = "overview";
  let tocObserver = null;

  function pagesInSet(setId) {
    return SETS[setId].groups.flatMap((g) => g.items.map((i) => i.id));
  }

  function nextPage(id) {
    const list = pagesInSet(DOC_PAGES[id].set);
    const i = list.indexOf(id);
    const nid = list[(i + 1) % list.length];
    return { id: nid, title: DOC_PAGES[nid].title };
  }

  function renderNav() {
    NAV.innerHTML = SETS[currentSet].groups
      .map((group) => {
        const items = group.items
          .map((item) => {
            const on = item.id === currentId;
            return (
              '<button type="button" data-doc="' +
              item.id +
              '" class="doc-nav-item w-full flex items-center gap-gutter-sm rounded-md px-gutter-sm py-gutter-sm text-left font-label text-label-md ' +
              (on
                ? "bg-hero-sage-deep/40 text-hero-paper-light border border-accent/30"
                : "text-dark-on-surface-variant hover:bg-dark-surface-container hover:text-dark-on-surface") +
              '"><span class="material-symbols-outlined text-[17px]" aria-hidden="true">' +
              item.icon +
              "</span><span>" +
              item.label +
              "</span></button>"
            );
          })
          .join("");
        return (
          '<div class="flex flex-col gap-gutter-xs"><div class="px-gutter-sm font-label text-label-sm text-accent">' +
          group.title +
          "</div>" +
          items +
          "</div>"
        );
      })
      .join("");
    NAV.querySelectorAll(".doc-nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        renderDoc(btn.getAttribute("data-doc"));
        closeMobileSidebar();
      });
    });
  }

  function bindToc() {
    if (tocObserver) tocObserver.disconnect();
    tocEl.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const target = document.getElementById(a.getAttribute("href").slice(1));
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    const heads = bodyEl.querySelectorAll("h2[id]");
    if (!heads.length || !("IntersectionObserver" in window)) return;
    tocObserver = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((x) => x.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (!vis) return;
        tocEl.querySelectorAll("a").forEach((a) => {
          const on = a.getAttribute("href") === "#" + vis.target.id;
          a.classList.toggle("bg-hero-sage-deep/40", on);
          a.classList.toggle("text-hero-paper-light", on);
          a.classList.toggle("text-dark-on-surface-variant", !on);
        });
      },
      { root: docsMain, threshold: 0.4, rootMargin: "-10% 0px -50% 0px" }
    );
    heads.forEach((h) => tocObserver.observe(h));
  }

  function renderDoc(id) {
    const page = DOC_PAGES[id];
    if (!page) return;
    currentId = id;
    currentSet = page.set;
    titleEl.textContent = page.title;
    subEl.textContent = page.subtitle;
    bodyEl.innerHTML = page.html;
    bodyEl.classList.remove("doc-fade");
    void bodyEl.offsetWidth;
    bodyEl.classList.add("doc-fade");
    const nxt = nextPage(id);
    nextBtn.setAttribute("data-next", nxt.id);
    nextTitle.textContent = nxt.title;
    tocEl.innerHTML = page.toc
      .map(
        (item, idx) =>
          '<a href="#' +
          item.id +
          '" class="toc-link rounded-md px-gutter-sm py-gutter-xs font-label text-label-md ' +
          (idx === 0 ? "bg-hero-sage-deep/40 text-hero-paper-light" : "text-dark-on-surface-variant hover:text-hero-paper-light") +
          '">' +
          item.label +
          "</a>"
      )
      .join("");
    versionLabel.textContent = SETS[currentSet].label;
    document.querySelectorAll(".version-option").forEach((opt) => {
      const on = opt.getAttribute("data-set") === currentSet;
      opt.classList.toggle("bg-hero-sage-deep/40", on);
      opt.classList.toggle("text-hero-paper-light", on);
      opt.classList.toggle("text-dark-on-surface-variant", !on);
      const check = opt.querySelector(".version-check");
      if (check) check.classList.toggle("text-transparent", !on);
      if (check) check.classList.toggle("text-accent", on);
    });
    history.replaceState(null, "", "#" + id);
    if (docsMain) docsMain.scrollTop = 0;
    renderNav();
    bodyEl.querySelectorAll(".copy-code-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const raw = (btn.getAttribute("data-copy-code") || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        if (navigator.clipboard) navigator.clipboard.writeText(raw).catch(() => undefined);
        const icon = btn.querySelector(".material-symbols-outlined");
        if (icon) {
          icon.textContent = "check";
          setTimeout(() => {
            icon.textContent = "content_copy";
          }, 1400);
        }
      });
    });
    bindToc();
  }

  function switchSet(setId) {
    currentSet = setId;
    renderDoc(pagesInSet(setId)[0]);
  }

  nextBtn.addEventListener("click", () => renderDoc(nextBtn.getAttribute("data-next")));

  const copyMdBtn = document.getElementById("copy-md-btn");
  copyMdBtn.addEventListener("click", () => {
    const md = (DOC_PAGES[currentId] || DOC_PAGES.overview).markdown;
    if (navigator.clipboard) navigator.clipboard.writeText(md).catch(() => undefined);
    const label = document.getElementById("copy-md-label");
    const icon = document.getElementById("copy-md-icon");
    label.textContent = "Copié";
    icon.textContent = "check";
    setTimeout(() => {
      label.textContent = "Copier en Markdown";
      icon.textContent = "content_copy";
    }, 1600);
  });

  const openMenuBtn = document.getElementById("open-menu-btn");
  const openMenuDropdown = document.getElementById("open-menu-dropdown");
  openMenuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (openMenuDropdown.hasAttribute("hidden")) openMenuDropdown.removeAttribute("hidden");
    else openMenuDropdown.setAttribute("hidden", "");
  });

  const versionBtn = document.getElementById("version-btn");
  const versionMenu = document.getElementById("version-menu");
  versionBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (versionMenu.hasAttribute("hidden")) versionMenu.removeAttribute("hidden");
    else versionMenu.setAttribute("hidden", "");
  });
  document.querySelectorAll(".version-option").forEach((opt) => {
    opt.addEventListener("click", () => {
      versionMenu.setAttribute("hidden", "");
      switchSet(opt.getAttribute("data-set"));
    });
  });
  document.addEventListener("click", () => {
    openMenuDropdown.setAttribute("hidden", "");
    versionMenu.setAttribute("hidden", "");
  });

  const sidebar = document.getElementById("docs-sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const collapseBtn = document.getElementById("sidebar-collapse-btn");
  const expandBtn = document.getElementById("sidebar-expand-btn");

  function closeMobileSidebar() {
    sidebar.classList.add("-translate-x-full");
    backdrop.setAttribute("hidden", "");
  }

  collapseBtn.addEventListener("click", () => {
    if (window.innerWidth < 1024) closeMobileSidebar();
    else {
      sidebar.classList.add("is-collapsed");
      expandBtn.classList.remove("lg:hidden");
    }
  });
  expandBtn.addEventListener("click", () => {
    if (window.innerWidth < 1024) {
      sidebar.classList.remove("-translate-x-full");
      backdrop.removeAttribute("hidden");
    } else {
      sidebar.classList.remove("is-collapsed");
      expandBtn.classList.add("lg:hidden");
    }
  });
  backdrop.addEventListener("click", closeMobileSidebar);

  const searchModal = document.getElementById("search-modal");
  const searchInput = document.getElementById("search-input");
  const searchResults = document.getElementById("search-results");

  function renderSearchResults(query) {
    const q = (query || "").trim().toLowerCase();
    const entries = pagesInSet(currentSet)
      .map((id) => [id, DOC_PAGES[id]])
      .filter(([, p]) => !q || p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q) || p.markdown.toLowerCase().includes(q));
    searchResults.innerHTML = entries.length
      ? entries
          .map(
            ([id, p]) =>
              '<button type="button" data-search-doc="' +
              id +
              '" class="w-full text-left rounded-md px-gutter-md py-gutter-sm hover:bg-hero-sage-deep/30 flex flex-col gap-gutter-xs"><span class="font-title text-title-md text-hero-paper-light">' +
              p.title +
              '</span><span class="font-body text-body-sm text-dark-on-surface-variant">' +
              p.subtitle +
              "</span></button>"
          )
          .join("")
      : '<p class="px-gutter-md py-gutter-md font-body text-body-sm text-dark-on-surface-variant">Aucun résultat dans cette doc.</p>';
    searchResults.querySelectorAll("[data-search-doc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        renderDoc(btn.getAttribute("data-search-doc"));
        searchModal.setAttribute("hidden", "");
      });
    });
  }

  function openSearch() {
    searchModal.removeAttribute("hidden");
    searchInput.value = "";
    renderSearchResults("");
    setTimeout(() => searchInput.focus(), 50);
  }

  document.getElementById("search-trigger-btn").addEventListener("click", openSearch);
  document.getElementById("search-close-btn").addEventListener("click", () => searchModal.setAttribute("hidden", ""));
  searchModal.addEventListener("click", (e) => {
    if (e.target === searchModal) searchModal.setAttribute("hidden", "");
  });
  searchInput.addEventListener("input", (e) => renderSearchResults(e.target.value));
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "Escape") searchModal.setAttribute("hidden", "");
  });

  const hash = (location.hash || "").replace("#", "");
  if (DOC_PAGES[hash]) renderDoc(hash);
  else renderDoc("overview");
  window.addEventListener("hashchange", () => {
    const id = (location.hash || "").replace("#", "");
    if (DOC_PAGES[id] && id !== currentId) renderDoc(id);
  });
})();
