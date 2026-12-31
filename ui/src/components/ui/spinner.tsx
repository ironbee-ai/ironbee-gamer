import { cn } from "@/lib/utils"

/** Work goes on: an open ring that turns. The words beside it say what. */
function Spinner({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" data-slot="spinner" className={cn("size-4 shrink-0 animate-spin text-primary", className)}>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export { Spinner }
