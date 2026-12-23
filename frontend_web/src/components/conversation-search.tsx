"use client";

import type { ComponentProps } from "react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { ghostButton, mono, paper } from "./surfaces";

export interface SearchHit {
  id: string;
  before: string;
  match: string;
  after: string;
  position: number;
}

export function ConversationSearch({
  query,
  hits,
  activeIndex,
  onQueryChange,
  onStep,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "query" | "hits" | "activeIndex" | "onQueryChange" | "onStep"
> & {
  query: string;
  hits: readonly SearchHit[];
  activeIndex: number;
  onQueryChange?: (query: string) => void;
  onStep?: (delta: number) => void;
}) {
  const safeIndex = Number.isFinite(activeIndex) ? activeIndex : 0;
  const index =
    hits.length === 0
      ? -1
      : Math.min(Math.max(safeIndex, 0), hits.length - 1);
  const active = index === -1 ? undefined : hits[index];

  return (
    <div
      data-slot="conversation-search"
      className={cn("flex w-full max-w-sm gap-2", className)}

      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div
          className={cn(
            paper,
            "flex items-center gap-2 rounded-sm py-1.5 pr-1.5 pl-3",
          )}
        >
          <SearchIcon className="text-muted-foreground size-3.5 shrink-0" />
          <input
            value={query}
            onChange={(event) => onQueryChange?.(event.target.value)}
            placeholder="Rechercher dans la conversation"
            aria-label="Rechercher dans la conversation"
            className="text-foreground/85 placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] outline-none"
          />
          <span
            className={cn(mono, "text-muted-foreground shrink-0 tabular-nums")}
          >
            {hits.length === 0 ? "0" : `${index + 1}/${hits.length}`}
          </span>
          {onStep && (
            <>
              <button
                type="button"
                aria-label="Occurrence précédente"
                onClick={() => onStep(-1)}
                className={cn(ghostButton, "size-6 shrink-0")}
              >
                <ChevronUpIcon className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Occurrence suivante"
                onClick={() => onStep(1)}
                className={cn(ghostButton, "size-6 shrink-0")}
              >
                <ChevronDownIcon className="size-3.5" />
              </button>
            </>
          )}
        </div>

        {active && (
          <div
            className={cn(
              "fade-in animate-in rounded-sm px-3 py-2 text-xs leading-relaxed duration-200 motion-reduce:animate-none soft-field bg-light-surface-container-lowest",
            )}
          >
            <span className="text-muted-foreground">{active.before}</span>
            <span className="text-light-on-surface rounded-sm bg-[#A67C52]/25 px-0.5">
              {active.match}
            </span>
            <span className="text-muted-foreground">{active.after}</span>
          </div>
        )}
      </div>

      <div className="relative w-1.5 shrink-0 rounded-sm bg-light-outline-variant/35 forced-colors:border">
        {hits.map((hit, i) => (
          <span
            key={hit.id}
            aria-hidden
            className={cn(
              "absolute inset-x-0 h-1 rounded-full transition-colors duration-200",
              i === index
                ? "bg-[#A67C52] forced-colors:bg-[Highlight]"
                : "bg-[#A67C52]/35 forced-colors:bg-[CanvasText]",
            )}
            style={{ top: `${hit.position}%` }}
          />
        ))}
      </div>
    </div>
  );
}
