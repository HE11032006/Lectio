import { useState } from "react";
import { CheckCircle2, ChevronRight, RotateCw, XCircle } from "lucide-react";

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

type MindMapData = {
  root: string;
  branches: {
    title: string;
    page?: number;
    children: string[];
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
    | "mindmap"
    | "podcast"
    | "summary"
    | "html"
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

  if (kind === "mindmap") {
    const parsed = tryParseJson<MindMapData>(content);
    if (parsed?.root && parsed?.branches?.length) {
      return <GraphicalMindMap data={parsed} onJumpPage={onJumpPage} />;
    }
  }

  return (
    <div className="font-body text-body-md text-light-on-surface-variant whitespace-pre-wrap">
      {content}
    </div>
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
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-2.5 py-1.5 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant/60">
        <span className="font-label text-label-sm text-light-on-surface">
          Progression : {answeredCount}/{data.questions.length}
        </span>
        <span className="font-mono text-mono-xs text-light-primary font-semibold">
          Score : {score}/{data.questions.length}
        </span>
      </div>

      {data.questions.map((q, qIdx) => {
        const picked = answers[qIdx];
        const isAnswered = picked !== undefined;
        return (
          <div
            key={qIdx}
            className="p-2.5 rounded-DEFAULT bg-light-surface-container-low/70 border border-light-outline-variant/70 flex flex-col gap-2"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-label text-label-sm text-light-on-surface">
                {qIdx + 1}. {q.question}
              </p>
              {q.page && onJumpPage && (
                <button
                  type="button"
                  onClick={() => onJumpPage(q.page!)}
                  className="px-2 py-0.5 rounded-full bg-light-surface-container border border-light-outline-variant font-mono text-mono-xs text-light-on-surface shrink-0 hover:border-light-primary"
                >
                  p. {q.page}
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1">
              {q.options.map((opt, oIdx) => {
                const isPicked = picked === oIdx;
                const isRight = q.answerIndex === oIdx;
                let style =
                  "bg-light-surface-container-lowest border-light-outline-variant text-light-on-surface hover:bg-light-surface-container";
                if (isAnswered) {
                  if (isRight) {
                    style = "bg-emerald-50 border-emerald-500 text-emerald-900";
                  } else if (isPicked) {
                    style = "bg-red-50 border-red-400 text-red-900";
                  }
                }
                return (
                  <button
                    key={oIdx}
                    type="button"
                    onClick={() => setAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))}
                    className={`w-full text-left px-2.5 py-1.5 rounded-sm border text-label-sm flex items-center justify-between gap-2 transition-colors ${style}`}
                  >
                    <span>{opt}</span>
                    {isAnswered && isRight && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
                    {isAnswered && isPicked && !isRight && <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
                  </button>
                );
              })}
            </div>

            {isAnswered && q.explanation && (
              <p className="font-body text-mono-xs text-light-on-surface-variant pt-1 border-t border-light-outline-variant/40">
                {q.explanation}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function InteractiveFlashcards({
  data,
  onJumpPage,
}: {
  data: FlashcardsData;
  onJumpPage?: (pageNo: number) => void;
}) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const card = data.cards[index] ?? data.cards[0];

  return (
    <div className="flex flex-col gap-2.5">
      <button
        type="button"
        onClick={() => setFlipped((v) => !v)}
        className="w-full min-h-[130px] p-3.5 rounded-md border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container transition-colors text-left flex flex-col justify-between gap-3"
      >
        <div className="flex items-center justify-between w-full">
          <span className="font-mono text-mono-xs text-light-primary uppercase">
            {flipped ? "Réponse" : card.title || "Concept"}
          </span>
          <RotateCw className="w-3.5 h-3.5 text-light-on-surface-variant" />
        </div>
        <p className="font-body text-body-md text-light-on-surface">
          {flipped ? card.back : card.front}
        </p>
        <div className="flex items-center justify-between w-full text-mono-xs text-light-on-surface-variant">
          <span>Cliquer pour retourner</span>
          {card.page && onJumpPage && (
            <span
              onClick={(e) => {
                e.stopPropagation();
                onJumpPage(card.page!);
              }}
              className="px-2 py-0.5 rounded-full bg-light-surface-container-lowest border border-light-outline-variant font-mono hover:border-light-primary"
            >
              p. {card.page}
            </span>
          )}
        </div>
      </button>

      <div className="flex items-center justify-between">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => {
            setIndex((i) => Math.max(0, i - 1));
            setFlipped(false);
          }}
          className="px-2.5 py-1 rounded-DEFAULT border border-light-outline-variant text-label-sm disabled:opacity-40"
        >
          Précédente
        </button>
        <span className="font-mono text-mono-xs text-light-on-surface-variant">
          {index + 1} / {data.cards.length}
        </span>
        <button
          type="button"
          disabled={index >= data.cards.length - 1}
          onClick={() => {
            setIndex((i) => Math.min(data.cards.length - 1, i + 1));
            setFlipped(false);
          }}
          className="px-2.5 py-1 rounded-DEFAULT border border-light-outline-variant text-label-sm disabled:opacity-40"
        >
          Suivante
        </button>
      </div>
    </div>
  );
}

function GraphicalMindMap({
  data,
  onJumpPage,
}: {
  data: MindMapData;
  onJumpPage?: (pageNo: number) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {/* Central Root Node */}
      <div className="px-3 py-2 rounded-lg bg-light-primary text-light-on-primary font-label text-label-lg text-center shadow-sm">
        {data.root}
      </div>

      {/* Branches */}
      <div className="pl-3 border-l-2 border-light-primary/40 flex flex-col gap-2.5">
        {data.branches.map((branch, idx) => (
          <div key={idx} className="relative pl-3">
            <span className="absolute -left-[14px] top-3 w-3 h-0.5 bg-light-primary/40" />
            <div className="p-2.5 rounded-DEFAULT bg-light-surface-container-low border border-light-outline-variant flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-label text-label-sm text-light-on-surface font-semibold">
                  {branch.title}
                </span>
                {branch.page && onJumpPage && (
                  <button
                    type="button"
                    onClick={() => onJumpPage(branch.page!)}
                    className="px-1.5 py-0.5 rounded-full bg-light-surface-container-lowest border border-light-outline-variant font-mono text-mono-xs hover:border-light-primary shrink-0"
                  >
                    p. {branch.page}
                  </button>
                )}
              </div>
              <div className="flex flex-col gap-1 pl-1">
                {branch.children.map((child, cIdx) => (
                  <div key={cIdx} className="flex items-start gap-1.5 text-label-sm text-light-on-surface-variant">
                    <ChevronRight className="w-3.5 h-3.5 text-light-primary shrink-0 mt-0.5" />
                    <span>{child}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
