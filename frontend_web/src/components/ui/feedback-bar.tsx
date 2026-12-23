import { cn } from "@/lib/utils"
import { ThumbsDown, ThumbsUp, X } from "lucide-react"

type FeedbackBarProps = {
  className?: string
  title?: string
  icon?: React.ReactNode
  onHelpful?: () => void
  onNotHelpful?: () => void
  onClose?: () => void
}

export function FeedbackBar({
  className,
  title,
  icon,
  onHelpful,
  onNotHelpful,
  onClose,
}: FeedbackBarProps) {
  return (
    <div
      className={cn(
        "soft-field inline-flex w-full rounded-sm bg-light-surface-container-lowest text-[13px] shadow-[0_1px_2px_rgba(59,82,73,0.04)]",
        className
      )}
    >
      <div className="flex w-full items-center justify-between">
        <div className="flex flex-1 items-center justify-start gap-3 py-2.5 pl-3.5 text-left">
          {icon}
          <span className="font-body text-[13px] leading-5 font-medium text-light-on-surface">
            {title}
          </span>
        </div>
        <div className="flex items-center justify-center gap-0.5 px-2.5 py-0">
          <button
            type="button"
            className="flex size-8 items-center justify-center rounded-sm text-light-on-surface-variant transition-colors hover:text-light-primary"
            aria-label="Réponse utile"
            onClick={onHelpful}
          >
            <ThumbsUp className="size-4" />
          </button>
          <button
            type="button"
            className="flex size-8 items-center justify-center rounded-sm text-light-on-surface-variant transition-colors hover:text-light-error"
            aria-label="Réponse peu utile"
            onClick={onNotHelpful}
          >
            <ThumbsDown className="size-4" />
          </button>
        </div>
        <div className="flex items-center justify-center border-l border-light-outline-variant/50">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center rounded-sm p-2.5 text-light-on-surface-variant transition-colors hover:text-light-on-surface"
            aria-label="Fermer"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
