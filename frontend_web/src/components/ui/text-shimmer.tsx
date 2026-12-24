import { cn } from "@/lib/utils"

export type TextShimmerProps = {
  as?: string
  duration?: number
  spread?: number
  children: React.ReactNode
} & React.HTMLAttributes<HTMLElement>

export function TextShimmer({
  as = "span",
  className,
  duration = 4,
  spread = 20,
  children,
  ...props
}: TextShimmerProps) {
  const dynamicSpread = Math.min(Math.max(spread, 5), 45)
  const Component = as as React.ElementType

  return (
    <Component
      className={cn(
        "bg-clip-text font-medium text-transparent",
        "animate-[lectio-shimmer_1.6s_linear_infinite]",
        className
      )}
      style={{
        backgroundImage: `linear-gradient(90deg, var(--c-on-surface-variant) ${46 - dynamicSpread}%, var(--c-on-surface) 48%, var(--c-surface-bright, #FFFFFF) 50%, var(--c-on-surface) 52%, var(--c-on-surface-variant) ${54 + dynamicSpread}%)`,
        backgroundSize: "220% 100%",
        animationDuration: `${duration}s`,
      }}
      {...props}
    >
      {children}
    </Component>
  )
}
