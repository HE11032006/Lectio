"use client";

import type { ComponentProps } from "react";
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { ShimmerLabel } from "./surfaces";

export interface ErrorStateProps extends Omit<
  ComponentProps<"div">,
  "children" | "role"
> {
  title: string;
  detail: string;
  retrying: boolean;
  onRetry: () => void;
}

export function ErrorState({
  title,
  detail,
  retrying,
  onRetry,
  className,
  ...props
}: ErrorStateProps) {
  if (retrying) {
    return (
      <div
        data-slot="error-state"
        key="retrying"
        role="status"
        className={cn(
          "fade-in animate-in flex w-full max-w-sm items-center gap-2.5 text-sm duration-300 motion-reduce:animate-none",
          className,
        )}
        {...props}
      >
        <RefreshCwIcon className="text-muted-foreground size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
        <ShimmerLabel className="text-muted-foreground relative inline-block">
          Nouvelle tentative…
        </ShimmerLabel>
      </div>
    );
  }

  return (
    <div
      data-slot="error-state"
      key="error"
      role="alert"
      className={cn(
        "fade-in animate-in flex w-full max-w-md items-start gap-2.5 rounded-sm border border-light-error/25 bg-light-error/[0.05] px-4 py-3 text-sm duration-300 motion-reduce:animate-none dark:bg-light-error/10",
        className,
      )}
      {...props}
    >
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-light-error" />
      <div className="min-w-0">
        <p className="font-body text-[13px] leading-5 font-medium text-light-error">
          {title}
        </p>
        <p className="mt-0.5 font-body text-[12px] leading-4 text-light-error/80">
          {detail}
        </p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="ms-auto flex shrink-0 items-center gap-1.5 rounded-sm border border-light-error/25 bg-light-surface-container-lowest px-2.5 py-1 text-[12px] font-medium text-light-error transition-colors hover:bg-light-error/10"
      >
        <RefreshCwIcon className="size-3" />
        Réessayer
      </button>
    </div>
  );
}
