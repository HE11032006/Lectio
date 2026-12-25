import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Clock, Trophy, X, XCircle } from "lucide-react";

type QuizData = {
  questions: {
    question: string;
    options: string[];
    answerIndex: number;
    page?: number;
    explanation?: string;
  }[];
};

type FlashcardsData = {
  cards: {
    title?: string;
    front: string;
    back: string;
    page?: number;
  }[];
};

function tryParseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function StudioArtifactView({
  kind,
  content,
  onJumpPage,
}: {
  kind:
    | "note"
    | "quiz"
    | "report"
    | "podcast"
    | "summary"
    | "docx"
    | "pdf"
    | "xlsx"
    | "flashcards";
  content: string;
  onJumpPage?: (pageNo: number) => void;
}) {
  if (kind === "quiz") {
    const parsed = tryParseJson<QuizData>(content);
    if (parsed?.questions?.length) {
      return <InteractiveQuiz data={parsed} onJumpPage={onJumpPage} />;
    }
  }

  if (kind === "report" || kind === "flashcards") {
    const parsed = tryParseJson<FlashcardsData>(content);
    if (parsed?.cards?.length) {
      return <InteractiveFlashcards data={parsed} onJumpPage={onJumpPage} />;
    }
  }

  return <MarkdownNoteView content={content} />;
}

function renderInline(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-medium text-light-on-surface">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function MarkdownNoteView({
  title,
  content,
}: {
  title?: string;
  content: string;
}) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: { type: "h1" | "h2" | "h3" | "p" | "li" | "gap"; text: string }[] = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (blocks[blocks.length - 1]?.type !== "gap") blocks.push({ type: "gap", text: "" });
      continue;
    }
    if (line.startsWith("### ")) blocks.push({ type: "h3", text: line.slice(4).trim() });
    else if (line.startsWith("## ")) blocks.push({ type: "h2", text: line.slice(3).trim() });
    else if (line.startsWith("# ")) blocks.push({ type: "h1", text: line.slice(2).trim() });
    else if (/^[-*•]\s+/.test(line)) blocks.push({ type: "li", text: line.replace(/^[-*•]\s+/, "") });
    else blocks.push({ type: "p", text: line.replace(/^>\s?/, "") });
  }

  return (
    <article className="mx-auto w-full max-w-[42rem] py-2">
      {title ? (
        <h1 className="font-headline text-[28px] leading-tight tracking-[-0.03em] text-light-on-surface mb-6">
          {title}
        </h1>
      ) : null}
      {blocks.map((block, i) => {
        if (block.type === "gap") return <div key={i} className="h-3" />;
        if (block.type === "h1") {
          return (
            <h2 key={i} className="font-headline text-[22px] leading-snug text-light-on-surface mt-7 mb-2">
              {renderInline(block.text)}
            </h2>
          );
        }
        if (block.type === "h2") {
          return (
            <h3 key={i} className="font-headline text-[18px] leading-snug text-light-on-surface mt-6 mb-2">
              {renderInline(block.text)}
            </h3>
          );
        }
        if (block.type === "h3") {
          return (
            <h4 key={i} className="font-label text-[15px] font-semibold text-light-on-surface mt-4 mb-1.5">
              {renderInline(block.text)}
            </h4>
          );
        }
        if (block.type === "li") {
          return (
            <div key={i} className="flex gap-2.5 pl-1 py-[3px]">
              <span className="mt-[9px] w-1.5 h-1.5 rounded-full bg-light-on-surface-variant shrink-0" />
              <p className="font-body text-[15px] leading-7 text-light-on-surface/90">{renderInline(block.text)}</p>
            </div>
          );
        }
        return (
          <p key={i} className="font-body text-[15px] leading-7 text-light-on-surface/90 mb-2">
            {renderInline(block.text)}
          </p>
        );
      })}
    </article>
  );
}

function InteractiveQuiz({
  data,
  onJumpPage,
}: {
  data: QuizData;
  onJumpPage?: (pageNo: number) => void;
}) {
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const score = data.questions.reduce(
    (acc, q, idx) => (answers[idx] === q.answerIndex ? acc + 1 : acc),
    0
  );
  const answeredCount = Object.keys(answers).length;

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between px-3.5 py-2.5 rounded-2xl border border-light-outline-variant/60 bg-light-surface-container-low">
        <span className="font-label text-body-md text-light-on-surface">
          Progression : {answeredCount}/{data.questions.length}
        </span>
        <span className="font-mono text-label-sm text-light-primary font-semibold">
          Score : {score}/{data.questions.length}
        </span>
      </div>

      {data.questions.map((q, qIdx) => {
        const picked = answers[qIdx];
        const isAnswered = picked !== undefined;
        return (
          <div
            key={qIdx}
            className="p-4 rounded-2xl border border-light-outline-variant/60 bg-light-surface-container-low/70 shadow-[0_4px_16px_-10px_rgba(59,82,73,0.14)] flex flex-col gap-3"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-label text-[15px] leading-snug font-semibold text-light-on-surface">
                {qIdx + 1}. {q.question}
              </p>
              {q.page && onJumpPage && (
                <button
                  type="button"
                  onClick={() => onJumpPage(q.page!)}
                  className="px-2.5 py-0.5 rounded-full border border-light-outline-variant/60 bg-light-surface-container-lowest font-mono text-mono-xs text-light-on-surface shrink-0 hover:border-light-primary"
                >
                  p. {q.page}
                </button>
              )}
            </div>

            <div className="flex flex-col gap-2">
              {q.options.map((opt, oIdx) => {
                const isPicked = picked === oIdx;
                const isRight = q.answerIndex === oIdx;
                let style =
                  "border-light-outline-variant/60 bg-light-surface-container-lowest text-light-on-surface hover:border-light-primary/45 hover:bg-[#E7EDE9] dark:hover:bg-[#31403A]";
                if (isAnswered) {
                  if (isRight) {
                    style = "bg-emerald-50 border-emerald-500 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200";
                  } else if (isPicked) {
                    style = "bg-red-50 border-red-400 text-red-900 dark:bg-red-950/50 dark:text-red-200";
                  }
                }
                return (
                  <button
                    key={oIdx}
                    type="button"
                    onClick={() => setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))}
                    className={`w-full text-left px-3.5 py-2.5 rounded-xl border text-[14px] leading-snug flex items-center justify-between gap-2 transition-colors ${style}`}
                  >
                    <span>{opt}</span>
                    {isAnswered && isRight && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
                    {isAnswered && isPicked && !isRight && <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
                  </button>
                );
              })}
            </div>

            {isAnswered && q.explanation && (
              <p className="font-body text-label-sm text-light-on-surface-variant pt-2 border-t border-light-outline-variant/40">
                {q.explanation}
              </p>
            )}
          </div>
        );
      })}

      {answeredCount === data.questions.length && data.questions.length > 0 && (
        <div className="p-4 rounded-2xl border border-light-primary/35 bg-light-primary/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Trophy className="w-5 h-5 text-light-primary shrink-0" />
            <div>
              <p className="font-label text-body-md font-semibold text-light-on-surface">
                Score final : {score} / {data.questions.length} (
                {Math.round((score / data.questions.length) * 100)}%)
              </p>
              <p className="font-body text-label-sm text-light-on-surface-variant">
                {score === data.questions.length
                  ? "Parfait ! Toutes les réponses sont justes."
                  : score >= data.questions.length / 2
                    ? "Bon résultat, relisez les passages cités pour consolider."
                    : "Reprenez les sources associées pour approfondir."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAnswers({})}
            className="px-3.5 py-1.5 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm shrink-0"
          >
            Recommencer
          </button>
        </div>
      )}
    </div>
  );
}

type CardMastery = "daily" | "review" | "mastered";

function InteractiveFlashcards({
  data,
  onJumpPage,
}: {
  data: FlashcardsData;
  onJumpPage?: (pageNo: number) => void;
}) {
  const [filter, setFilter] = useState<"daily" | "review" | "mastered" | "all">("daily");
  const [statusByIndex, setStatusByIndex] = useState<Record<number, CardMastery>>({});
  const [cursor, setCursor] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const counts = data.cards.reduce(
    (acc, _, idx) => {
      const s = statusByIndex[idx] ?? "daily";
      acc[s] += 1;
      return acc;
    },
    { daily: 0, review: 0, mastered: 0 }
  );

  const filteredIndices = data.cards
    .map((_, idx) => idx)
    .filter((idx) => (filter === "all" ? true : (statusByIndex[idx] ?? "daily") === filter));

  const activeList = filteredIndices.length > 0 ? filteredIndices : data.cards.map((_, i) => i);
  const safeCursor = Math.min(cursor, Math.max(0, activeList.length - 1));
  const cardIdx = activeList[safeCursor] ?? 0;
  const card = data.cards[cardIdx] ?? data.cards[0];

  const markAndNext = (nextStatus: CardMastery) => {
    setStatusByIndex((prev) => ({ ...prev, [cardIdx]: nextStatus }));
    setFlipped(false);
    setCursor((c) => (c + 1 < activeList.length ? c + 1 : 0));
  };

  return (
    <div className="flex flex-col items-center gap-4">
      {/* Barre de filtres style NotebookLM */}
      <div className="w-full flex items-center justify-center">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-full bg-light-surface-container border border-light-outline-variant/60">
          {(
            [
              { id: "daily", label: `Pile du jour (${counts.daily})`, icon: true },
              { id: "review", label: `À réviser (${counts.review})`, icon: false },
              { id: "mastered", label: `Maîtrisée (${counts.mastered})`, icon: false },
              { id: "all", label: `Toutes (${data.cards.length})`, icon: false },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setFilter(tab.id);
                setCursor(0);
                setFlipped(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-label text-mono-xs transition-colors ${
                filter === tab.id
                  ? "bg-light-surface-container-lowest text-light-on-surface shadow-xs font-semibold"
                  : "text-light-on-surface-variant hover:text-light-on-surface"
              }`}
            >
              {tab.icon && <Clock className="w-3.5 h-3.5 text-light-primary" />}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Grande carte centrale avec transition flip 3D */}
      <div className="w-full" style={{ perspective: 1200 }}>
        <motion.button
          type="button"
          onClick={() => setFlipped((v) => !v)}
          animate={{ rotateY: flipped ? 180 : 0 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          style={{ transformStyle: "preserve-3d" }}
          className="relative w-full min-h-[240px] rounded-2xl text-left focus:outline-none"
        >
          {/* Recto */}
          <div
            style={{ backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" }}
            className="w-full min-h-[240px] p-6 rounded-2xl border border-light-outline-variant/60 bg-light-surface-container-lowest shadow-[0_8px_26px_-14px_rgba(59,82,73,0.2)] hover:border-light-primary/45 transition-colors flex flex-col justify-between gap-4"
          >
            <div className="flex items-center justify-between w-full">
              <span className="font-mono text-label-sm text-light-on-surface-variant">
                {safeCursor + 1}/{activeList.length}
              </span>
              {card.page && onJumpPage && (
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpPage(card.page!);
                  }}
                  className="px-2.5 py-0.5 rounded-full border border-light-outline-variant/60 bg-light-surface-container-low font-mono text-mono-xs text-light-primary hover:border-light-primary"
                >
                  p. {card.page}
                </span>
              )}
            </div>

            <div className="flex-1 flex items-center py-2">
              <p className="font-body text-[19px] leading-snug font-medium text-light-on-surface">
                {card.front}
              </p>
            </div>

            <div className="w-full text-center">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Afficher la réponse
              </span>
            </div>
          </div>

          {/* Verso */}
          <div
            style={{
              backfaceVisibility: "hidden",
              WebkitBackfaceVisibility: "hidden",
              transform: "rotateY(180deg)",
            }}
            className="absolute inset-0 w-full min-h-[240px] p-6 rounded-2xl border border-light-primary/35 bg-light-surface-container-low/90 shadow-[0_8px_26px_-14px_rgba(59,82,73,0.24)] flex flex-col justify-between gap-4 overflow-y-auto workspace-scroll"
          >
            <div className="flex items-center justify-between w-full">
              <span className="font-mono text-mono-xs uppercase tracking-wider text-light-primary font-semibold">
                Réponse · {safeCursor + 1}/{activeList.length}
              </span>
              {card.page && onJumpPage && (
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpPage(card.page!);
                  }}
                  className="px-2.5 py-0.5 rounded-full border border-light-outline-variant/60 bg-light-surface-container-lowest font-mono text-mono-xs text-light-primary hover:border-light-primary"
                >
                  p. {card.page}
                </span>
              )}
            </div>

            <div className="flex-1 flex items-center py-2">
              <p className="font-body text-[17px] leading-relaxed text-light-on-surface">
                {card.back}
              </p>
            </div>

            <div className="w-full text-center">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Masquer la réponse
              </span>
            </div>
          </div>
        </motion.button>
      </div>

      {/* Contrôles bas style NotebookLM */}
      <div className="w-full flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label="Carte précédente"
          disabled={safeCursor === 0}
          onClick={() => {
            setCursor((c) => Math.max(0, c - 1));
            setFlipped(false);
          }}
          className="w-9 h-9 rounded-full flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container disabled:opacity-35 transition-colors shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => markAndNext("review")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-light-outline-variant/70 bg-light-surface-container-lowest text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            <span>Je ne sais pas</span>
          </button>
          <button
            type="button"
            onClick={() => markAndNext("review")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-light-outline-variant/70 bg-light-surface-container-lowest text-label-sm text-light-on-surface hover:bg-light-surface-container transition-colors"
          >
            <span>Je ne sais pas trop</span>
          </button>
          <button
            type="button"
            onClick={() => markAndNext("mastered")}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Je sais</span>
          </button>
        </div>

        <button
          type="button"
          aria-label="Carte suivante"
          disabled={safeCursor >= activeList.length - 1}
          onClick={() => {
            setCursor((c) => Math.min(activeList.length - 1, c + 1));
            setFlipped(false);
          }}
          className="w-9 h-9 rounded-full flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container disabled:opacity-35 transition-colors shrink-0"
        >
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
