import { useEffect, useRef } from "react";
import { watchFrames } from "@/lib/store";

/** A frame as the server sends it: 0x01, the length of its header, the header (JSON, its picture's format), the picture. */
function pictureOf(frame: ArrayBuffer): Blob | null {
    const view: DataView = new DataView(frame);
    if (view.getUint8(0) !== 0x01) {
        return null;
    }
    const length: number = view.getUint32(1);
    let png: boolean = false;
    try {
        png = (JSON.parse(new TextDecoder().decode(new Uint8Array(frame, 5, length))) as { format?: string }).format === "png";
    } catch {
        // A header that is not JSON: a JPEG.
    }
    return new Blob([new Uint8Array(frame, 5 + length)], { type: png ? "image/png" : "image/jpeg" });
}

/** The game as it is played now. A frame that comes while one is being drawn waits; only the newest waits. */
export function Screen({ name }: { name: string }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        let busy: boolean = false, next: ArrayBuffer | null = null, gone: boolean = false;
        const draw = async (frame: ArrayBuffer): Promise<void> => {
            if (busy) {
                next = frame;
                return;
            }
            busy = true;
            try {
                const picture: Blob | null = pictureOf(frame);
                const canvas: HTMLCanvasElement | null = ref.current;
                if (picture && canvas) {
                    const bitmap: ImageBitmap = await createImageBitmap(picture);
                    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
                        canvas.width = bitmap.width;
                        canvas.height = bitmap.height;
                    }
                    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
                    bitmap.close();
                }
            } catch {
                // A picture cut short: the next one shows.
            }
            busy = false;
            const waiting: ArrayBuffer | null = next;
            next = null;
            if (waiting && !gone) {
                void draw(waiting);
            }
        };
        const stop = watchFrames((f) => void draw(f));
        return () => { gone = true; stop(); };
    }, []);
    return <canvas ref={ref} role="img" aria-label={`${name} being played`} className="size-full object-contain" />;
}
