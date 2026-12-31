/**
 * The numbers of a profile's rules that are worth trying: an object literal named KNOBS at the top of its extractor or
 * its teacher (`var KNOBS = { brakeFrom: 12, margin: 0.8 };`). They are read and written in the source itself, so a
 * version stays plain code: the rules are the trainer's, the numbers in them can be tried by the thousand
 * (practice.ts), and the next tuner reads the numbers that came out best.
 */

const KNOBS: RegExp = /\bKNOBS\s*=\s*\{([^{}]*)\}/;
const ENTRY: RegExp = /(["']?)([A-Za-z_$][\w$]*)\1\s*:\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(?=\s*(?:,|$|\/[/*]))/gi;
/** Digits a tried number is written with. */
const DIGITS: number = 4;

/** The numbers in a source's KNOBS, by name; none when it has no such object. */
export function readKnobs(source: string): Record<string, number> {
    const body: string | undefined = KNOBS.exec(source)?.[1];
    const out: Record<string, number> = {};
    for (const m of body?.matchAll(ENTRY) ?? []) {
        out[m[2]] = Number(m[3]);
    }
    return out;
}

/** The source with these numbers in its KNOBS; names it does not have are left out. */
export function withKnobs(source: string, values: Record<string, number>): string {
    return source.replace(KNOBS, (whole: string, body: string): string =>
        whole.replace(
            body,
            (): string => body.replace(ENTRY, (entry: string, _quote: string, name: string, was: string): string => (Object.hasOwn(values, name) ? `${entry.slice(0, entry.length - was.length)}${Number(values[name].toPrecision(DIGITS))}` : entry))
        )
    );
}
