"use client";

import { type ComponentProps, useMemo } from "react";
import { cn } from "@/lib/utils";
import { take } from "./range";

export interface Segment {
  text: string;
  mono?: boolean;
}

export function StreamingText({
  segments,
  count,
  streaming,
  className,
  ...props
}: Omit<
  ComponentProps<"p">,
  "children" | "segments" | "count" | "streaming"
> & {
  segments: Segment[];
  count: number;
  streaming: boolean;
}) {
  const words = useMemo(
    () =>
      segments.flatMap((segment) =>
        segment.text
          .split(" ")
          .map((word) => ({ word, mono: segment.mono ?? false })),
      ),
    [segments],
  );
  const shown = take(words, count);

  return (
    <p
      data-slot="streaming-text"
      className={cn(
        "min-h-0 max-w-none text-pretty font-body text-body-lg leading-relaxed text-light-on-surface",
        className,
      )}
      {...props}
    >
      {shown.map(({ word, mono: isMono }, i) => {
        const fresh = streaming && shown.length - 1 - i < 2;
        return (
          <span
            key={i}
            className="motion-reduce:animate-none"
          >
            <span
              className={cn(
                "bg-none shadow-none decoration-transparent underline-offset-0 transition-colors duration-500 motion-reduce:transition-none",
                fresh
                  ? "text-light-primary"
                  : "text-light-on-surface",
                isMono &&
                  "rounded-sm bg-light-surface-container px-1.5 py-0.5 font-mono text-[0.85em] text-light-on-surface",
              )}
            >
              {word}
            </span>{" "}
          </span>
        );
      })}
    </p>
  );
}
