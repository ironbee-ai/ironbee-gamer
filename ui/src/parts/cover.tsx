import { useState, type ComponentProps } from "react";
import { Gamepad2Icon } from "lucide-react";
import { cn } from "@/lib/utils";

/** A game's picture; a plain tile where it has none, never the browser's broken-picture mark. */
export function Cover({ src, alt = "", className, ...props }: ComponentProps<"img">) {
    const [missing, setMissing] = useState<string | undefined>();
    if (missing !== undefined && missing === src) {
        return <span role={alt ? "img" : undefined} aria-label={alt || undefined} className={cn("flex shrink-0 items-center justify-center bg-muted text-muted-foreground", className)}><Gamepad2Icon className="size-1/2 max-h-10 max-w-10" /></span>;
    }
    return <img src={src} alt={alt} className={className} onError={() => setMissing(src)} {...props} />;
}
