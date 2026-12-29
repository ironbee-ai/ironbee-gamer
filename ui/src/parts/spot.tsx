import { useState } from "react";
import type { Spot } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The frame around a fault, the rest of the picture a little darker, and what to see there. `ratio`: the picture's own width over its height. */
export function SpotMark({ spot, ratio, shown = true }: { spot: Spot; ratio: number; shown?: boolean }) {
    const box = spot.box;
    if (!box || !ratio) {
        return null;
    }
    const wide: number = ratio / (16 / 9);
    // A little air around the place, inside the picture.
    const pad = { x: 0.008, y: 0.008 * ratio };
    const left: number = Math.max(0, box.x - pad.x), top: number = Math.max(0, box.y - pad.y);
    const width: number = Math.min(1, box.x + box.width + pad.x) - left, height: number = Math.min(1, box.y + box.height + pad.y) - top;
    const above: boolean = top > 0.12, inside: boolean = !above && top + height > 0.88;
    // The words reach away from the middle, where the enlarged part may be, as long as there is room.
    const right: boolean = left + width / 2 <= 0.5 ? left + width >= 0.42 : left > 0.58;
    const place = { left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` };
    return (
        <span aria-hidden="true" className={cn("pointer-events-none absolute inset-0 m-auto transition-opacity duration-200", shown ? "opacity-100" : "opacity-0")} style={{ width: `${Math.min(1, wide) * 100}%`, height: `${Math.min(1, 1 / wide) * 100}%` }}>
            <span className="absolute inset-0 overflow-hidden"><span className="absolute rounded-sm border-2 border-destructive shadow-[0_0_0_999px_rgb(0_0_0/0.3)]" style={place} /></span>
            {/* The words may reach out of a narrow picture, the frame may not. */}
            <span className="absolute" style={place}>
                <span className={cn("absolute rounded-sm bg-destructive px-2 py-0.5 text-[0.8rem] leading-snug font-medium whitespace-nowrap text-black", right ? "right-0" : "left-0", inside ? "top-1.5" : above ? "bottom-full mb-1.5" : "top-full mt-1.5", inside && (right ? "right-1.5" : "left-1.5"))}>{spot.label}</span>
            </span>
        </span>
    );
}

/** How much of the view's width the enlarged part takes, and how much larger it must be to be worth it. */
const CLOSE = 0.36, WORTH = 1.5;

/** A small place enlarged, in the corner away from it. */
function CloseUp({ src, spot, ratio }: { src: string; spot: Spot; ratio: number }) {
    const box = spot.box;
    if (!box || !ratio) {
        return null;
    }
    const view = 16 / 9;
    // The part shown, of the view's own shape, the place in its middle.
    const width: number = Math.min(1, view / ratio, Math.max(box.width * 1.8, (box.height * 1.8 * view) / ratio, 0.12 * Math.max(1, view / ratio)));
    const height: number = (width * ratio) / view;
    if (CLOSE / (width * Math.min(1, ratio / view)) < WORTH) {
        return null;
    }
    const x: number = Math.min(1 - width, Math.max(0, box.x + box.width / 2 - width / 2)), y: number = Math.min(1 - height, Math.max(0, box.y + box.height / 2 - height / 2));
    const at = (from: number, size: number): number => (size < 1 ? (from / (1 - size)) * 100 : 0);
    return (
        <span aria-hidden="true" className={cn("pointer-events-none absolute aspect-video rounded-sm border-2 border-destructive bg-black bg-no-repeat shadow-lg", box.x + box.width / 2 > 0.5 ? "left-3" : "right-3", box.y + box.height / 2 > 0.5 ? "top-3" : "bottom-3")}
            style={{ width: `${CLOSE * 100}%`, backgroundImage: `url("${src}")`, backgroundSize: `${100 / width}% ${100 / height}%`, backgroundPosition: `${at(x, width)}% ${at(y, height)}%` }} />
    );
}

/** A picture whole on black, a fault's place marked in it. */
export function SpotPicture({ src, alt, spot }: { src: string; alt: string; spot?: Spot }) {
    const [ratio, setRatio] = useState(0);
    return (
        <div className="relative aspect-video w-full bg-black">
            <img src={src} alt={spot ? `${alt}. Marked: ${spot.label}` : alt} onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} className="absolute inset-0 size-full object-contain" />
            {spot && <><SpotMark spot={spot} ratio={ratio} /><CloseUp src={src} spot={spot} ratio={ratio} /></>}
        </div>
    );
}
