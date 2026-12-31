/**
 * What a page's scripts say to the one who reads them (the trainer, whose only tool is Read): a build laid out in
 * lines it can page through, the game's own part of a build too big to read whole, the globals the code sets, and the
 * options it takes from the page's address.
 *
 * Most games built today are one bundle: the engine first, the game's own code after it, all in one file of a megabyte
 * or more on a handful of lines. Nothing here runs the code or parses it: words are counted. Property names, texts, key
 * names and page calls survive a minifier; that is enough to tell a game's code from a renderer's.
 */

/** A line longer than this is a build's, not a person's: the text is laid out anew. */
const MAX_LINE_CHARS: number = 1_000;
/** Where a build's line is broken: after the first `;`, `,`, `{` or `}` past this many characters. */
const LINE_CHARS: number = 160;
/** A part small enough for one Read (25,000 tokens; a minified build runs at some 2.5 characters a token). */
const PART_CHARS: number = 40_000;
/** The most of one build that is given to read. */
export const MAX_GAME_CHARS: number = 600_000;
/** What is shown around a global set, or an address option read. */
const CODE_BEFORE: number = 160;
const CODE_AFTER: number = 200;
const MAX_FOUND: number = 40;
/** How far from where it is set an address's name is followed: a minifier gives the same short name to other things further on. */
const NAME_REACH: number = 4_000;

/**
 * Words of a game's own code, whatever its kind: how it is kept (score, levels, turns), who is in it, what happens, how
 * it is played (keys, pointer) and the page calls it makes. None is here for one game: a kind of game that is missed
 * needs its kind's words.
 */
const GAME_WORDS: RegExp = new RegExp(
    `\\b(${[
        "score|hiscore|highscore|points|combo|streak|lives|health|hp|damage|level|stage|wave|round|timer|countdown|moves?|turns?",
        "player|enemy|enemies|opponent|rival|boss|npc|bullets?|weapon|ammo|obstacles?|coins?|money|inventory|pickups?|powerups?",
        "board|tiles?|pieces?|cards?|deck|paddle|puzzle|maze|checkpoints?|lap",
        "speed|jump|shoot|collision|collide[ds]?|crash(?:ed)?|hit|spawn|respawn|gameover|isGameOver|restart|pause[d]?|win|won|winner|lose|lost|finish(?:ed)?",
        "keydown|keyup|keyCode|mousedown|pointerdown|touchstart|Arrow(?:Up|Down|Left|Right)|Key[A-Z]|Space",
        "localStorage|getItem|setItem|innerHTML|textContent|getElementById|querySelector|requestAnimationFrame",
    ].join("|")})\\b`,
    "gi"
);
/** Words of an engine's: shaders, graphics calls, the inside of a renderer. */
const ENGINE_WORDS: RegExp =
    /\b(gl_[A-Z]\w+|uniforms?|varyings?|attributes?|precision|vec[234]f?|mat[34]x?[34]?f?|sampler2D|texture2D|GPU[A-Z]\w+|bindGroup\w*|isNode|nodeType|isBufferGeometry|BufferGeometry|InterleavedBuffer\w*|mipmaps?|swizzle|shaderStage|fragmentShader|vertexShader|bindTexture|bindFramebuffer|texParameteri|UNSIGNED_\w+|COMPRESSED_\w+|wasm|WebAssembly)\b/g;

/** Builds that are an engine or a library by their own file name, whatever their size. */
const LIBRARY_FILE: RegExp =
    /^(?:pixi|phaser|three|babylon|cocos2d(?:-js)?|playcanvas|createjs|easeljs|matter|planck|box2d|howler|jquery|react|react-dom|vue|gsap)(?:[.-](?:module|min|core|legacy|webgpu|all|esm|umd|prod(?:uction)?|dev(?:elopment)?|v?\d[\w.]*))*\.m?js$/i;

export interface CodePart {
    /** Its place in the build, from 1. */
    at: number;
    text: string;
    /** The game words found, the most frequent first ("speed 12"). */
    words: string[];
}

export interface GameCode {
    parts: CodePart[];
    /** Parts of the build there are, the ones left out among them. */
    of: number;
}

/** A name the code uses, and the code around it. */
export interface Found {
    name: string;
    code: string;
}

/** Whether a script is an engine or a library by its file name (`three.module.min.js`), not a game's build. */
export function isLibraryFile(url: string): boolean {
    let name: string = url;
    try {
        name = new URL(url).pathname;
    } catch {
        // not a URL: matched as it is
    }
    return LIBRARY_FILE.test(name.slice(name.lastIndexOf("/") + 1));
}

/** The text in lines that can be paged through: a build's long lines broken after a `;`, `,`, `{` or `}` (inside a text too: it is to be read, not run). */
export function layOut(text: string): string {
    return text
        .split("\n")
        .map((line: string): string => {
            if (line.length <= MAX_LINE_CHARS) {
                return line;
            }
            const out: string[] = [];
            let from: number = 0;
            while (line.length - from > LINE_CHARS) {
                let to: number = from + LINE_CHARS;
                const last: number = Math.min(line.length, from + MAX_LINE_CHARS);
                while (to < last && !";,{}".includes(line[to - 1])) {
                    to++;
                }
                out.push(line.slice(from, to));
                from = to;
            }
            out.push(line.slice(from));
            return out.join("\n");
        })
        .join("\n");
}

function count(text: string, words: RegExp): Map<string, number> {
    const found: Map<string, number> = new Map();
    for (const [word] of text.matchAll(words)) {
        const key: string = word.toLowerCase();
        found.set(key, (found.get(key) ?? 0) + 1);
    }
    return found;
}

const total: (found: Map<string, number>) => number = (found: Map<string, number>): number => [...found.values()].reduce((a: number, b: number): number => a + b, 0);

/**
 * The game's own part of a build: the text laid out and cut into parts, those that speak of a game rather than of a
 * renderer kept, up to `maxChars`, in the build's order. A bundler puts what a module needs before it, so of two parts
 * alike the later is the likelier the game's; the first and the last are always kept. No parts: an engine or library build.
 */
export function gameCode(text: string, maxChars: number = MAX_GAME_CHARS): GameCode {
    const cut: string[] = [];
    let part: string[] = [];
    let size: number = 0;
    for (const line of layOut(text).split("\n")) {
        if (size && size + line.length > PART_CHARS) {
            cut.push(part.join("\n"));
            part = [];
            size = 0;
        }
        part.push(line);
        size += line.length + 1;
    }
    cut.push(part.join("\n"));

    const scored: Array<CodePart & { score: number }> = cut.map((code: string, i: number): CodePart & { score: number } => {
        const words: Map<string, number> = count(code, GAME_WORDS);
        // A word said a hundred times weighs little more than one said ten times; many different words weigh.
        const game: number = [...words.values()].reduce((sum: number, n: number): number => sum + 1 + Math.log2(n), 0);
        const engine: number = Math.sqrt(total(count(code, ENGINE_WORDS)));
        return {
            at: i + 1,
            text: code,
            words: [...words].sort((a: [string, number], b: [string, number]): number => b[1] - a[1]).slice(0, 12).map(([word, n]: [string, number]): string => `${word} ${n}`),
            score: words.size ? game - engine + (10 * (i + 1)) / cut.length : -Infinity,
        };
    });
    const kept: CodePart[] = [];
    let chars: number = 0;
    const speaking: Array<CodePart & { score: number }> = scored.filter((s: CodePart & { score: number }): boolean => s.score > 0);
    // Where a bundler starts and ends is the game's, whatever words it uses: webpack writes the entry module first
    // (what it needs after it), others last.
    const ends: Array<CodePart & { score: number }> = speaking.length ? scored.filter((s: CodePart): boolean => s.at === 1 || s.at === cut.length) : [];
    const rest: Array<CodePart & { score: number }> = speaking.filter((s: CodePart & { score: number }): boolean => !ends.includes(s)).sort((a: { score: number }, b: { score: number }): number => b.score - a.score);
    for (const p of [...ends, ...rest]) {
        if (chars + p.text.length > maxChars) {
            break;
        }
        chars += p.text.length;
        kept.push({ at: p.at, text: p.text, words: p.words });
    }
    return { parts: kept.sort((a: CodePart, b: CodePart): number => a.at - b.at), of: cut.length };
}

function around(text: string, at: number, length: number): string {
    return text.slice(Math.max(0, at - CODE_BEFORE), at + length + CODE_AFTER).replace(/\s+/g, " ");
}

function findAll(text: string, pattern: RegExp, into: Map<string, Found>): void {
    for (const m of text.matchAll(pattern)) {
        const name: string = m[1];
        if (!into.has(name) && into.size < MAX_FOUND) {
            into.set(name, { name, code: around(text, m.index, m[0].length) });
        }
    }
}

/** The options the code reads from the page's address (`new URLSearchParams(location.search).has("debug")`, straight or through a name). */
export function addressOptions(text: string): Found[] {
    const found: Map<string, Found> = new Map();
    const read: string = "\\s*\\.\\s*(?:has|get)\\(\\s*[\"'`]([\\w-]{1,40})[\"'`]\\s*\\)";
    findAll(text, new RegExp(`(?:URLSearchParams\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)|searchParams)${read}`, "g"), found);
    // const q = new URLSearchParams(location.search), … q.has("debug")
    for (const m of text.matchAll(/([\w$]+)\s*=\s*(?:new URLSearchParams\(|new URL\([^()]*\)\.searchParams)/g)) {
        findAll(text.slice(m.index, m.index + NAME_REACH), new RegExp(`(?<![\\w$.])${m[1].replace(/\$/g, "\\$&")}${read}`, "g"), found);
    }
    // location.search.includes("debug"), /[?&]debug/.test(location.search)
    findAll(text, /location\.(?:search|href|hash)\.(?:includes|indexOf|match)\(\s*["'`/][?&#]?([\w-]{1,40})[=]?["'`/]/g, found);
    findAll(text, /\/(?:\[\?&\]|\\\?)([\w-]{1,40})[^/\n]{0,20}\/\.test\(\s*(?:\w+\.)?location\.(?:search|href)/g, found);
    return [...found.values()];
}

/** The page globals the code sets by name (`window.game = …`), with the code around each: what it holds, and when. */
export function globalsSet(text: string): Found[] {
    const found: Map<string, Found> = new Map();
    findAll(text, /(?<![\w$.])(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=(?![=>])/g, found);
    // A page's event handlers are no state.
    return [...found.values()].filter((f: Found): boolean => !/^on[a-z]+$/.test(f.name));
}
