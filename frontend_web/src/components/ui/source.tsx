"use client"

import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import { cn } from "@/lib/utils"
import { FileText } from "lucide-react"
import { createContext, useContext } from "react"

const SourceContext = createContext<{
  href: string
  domain: string
} | null>(null)

function useSourceContext() {
  const ctx = useContext(SourceContext)
  if (!ctx) throw new Error("Source.* must be used inside <Source>")
  return ctx
}

export type SourceProps = {
  href: string
  domain?: string
  children: React.ReactNode
}

export function Source({ href, domain: domainOverride, children }: SourceProps) {
  let domain = domainOverride ?? ""
  if (!domain) {
    try {
      domain = new URL(href).hostname
    } catch {
      domain = href.split("/").pop() || href
    }
  }

  return (
    <SourceContext.Provider value={{ href, domain }}>
      <HoverCard>
        {children}
      </HoverCard>
    </SourceContext.Provider>
  )
}

export type SourceTriggerProps = {
  label?: string | number
  showFavicon?: boolean
  onClick?: () => void
  className?: string
}

export function SourceTrigger({
  label,
  showFavicon = false,
  onClick,
  className,
}: SourceTriggerProps) {
  const { href, domain } = useSourceContext()
  const labelToShow = label ?? domain.replace("www.", "")
  const triggerClass = cn(
    "inline-flex h-6 max-w-56 items-center gap-1.5 overflow-hidden rounded-sm border border-light-outline-variant/60 bg-light-surface-container-lowest px-2 py-0 text-[12px] font-medium leading-4 text-light-on-surface shadow-[0_1px_2px_rgba(59,82,73,0.04)] no-underline transition-colors duration-150 hover:border-light-primary/40 hover:bg-[#F3E9DF] hover:text-light-on-surface",
    showFavicon ? "pr-2 pl-1.5" : "",
    className
  )

  if (onClick) {
    return (
      <HoverCardTrigger
        render={
          <button type="button" onClick={onClick} className={triggerClass} />
        }
      >
        {showFavicon && (
          <FileText className="size-3.5 shrink-0 text-light-primary" aria-hidden="true" />
        )}
        <span className="truncate text-center font-normal tabular-nums">
          {labelToShow}
        </span>
      </HoverCardTrigger>
    )
  }

  return (
    <HoverCardTrigger
      render={
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className={triggerClass}
        />
      }
    >
      {showFavicon && (
        <FileText className="size-3.5 shrink-0 text-light-primary" aria-hidden="true" />
      )}
      <span className="truncate text-center font-normal tabular-nums">
        {labelToShow}
      </span>
    </HoverCardTrigger>
  )
}

export type SourceContentProps = {
  title: string
  description: string
  onClick?: () => void
  className?: string
}

export function SourceContent({
  title,
  description,
  onClick,
  className,
}: SourceContentProps) {
  const { href, domain } = useSourceContext()
  const contentClass = cn("flex flex-col gap-2 p-3 text-left", className)
  const inner = (
    <>
      <div className="flex items-center gap-1.5">
        <FileText className="size-3.5 shrink-0 text-light-primary" aria-hidden="true" />
        <div className="truncate text-[12px] font-medium text-light-on-surface-variant">
          {domain.replace("www.", "")}
        </div>
      </div>
      <div className="line-clamp-2 text-[13px] font-medium leading-5 text-light-on-surface">
        {title}
      </div>
      <div className="line-clamp-3 text-[12px] leading-4 text-light-on-surface-variant">
        {description}
      </div>
    </>
  )

  return (
    <HoverCardContent className={cn("w-72 rounded-sm soft-menu p-0 shadow-xs", className)}>
      {onClick ? (
        <button type="button" onClick={onClick} className={cn(contentClass, "w-full")}>
          {inner}
        </button>
      ) : (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className={contentClass}
        >
          {inner}
        </a>
      )}
    </HoverCardContent>
  )
}
