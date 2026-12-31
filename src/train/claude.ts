/**
 * The trainer's LLM as the Claude Code CLI (`claude -p`), on its own login — no key is read here. (The other
 * CLI a trainer can be is Codex: codex.ts; which one, and its model: trainer-cli.ts.)
 *
 * One call runs the CLI once, non-interactively, in the training run's own work directory, with
 * one tool: Read, allowed for that directory only (the samples, sprite crops and end screens it is
 * asked to look at). The prompt carries text the game page drew, so it must not be able to send
 * the CLI reading anything else. No MCP servers, no saved session, and an environment with none of
 * this process's keys (`childEnv`).
 */

import { execFile, spawn } from "child_process";
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from "fs";
import { tmpdir } from "os";
import { delimiter, join } from "path";

/** The CLI's whole stream: the files the trainer reads come back in it too (a pixel sample runs to MBs). */
const MAX_OUTPUT_BYTES: number = 64 * 1024 * 1024;
/** A tuning call reads the runs and thinks: 10–20 minutes is common. */
export const DEFAULT_TRAINER_TIMEOUT_MS: number = 30 * 60_000;

/**
 * Silence that means a call's connection died: its stream says something every second or two, thinking too (measured
 * 2026-12-30: 1.6 s at most in a long thought). Without it a dead one was waited for until the time limit, half an hour.
 */
export const TRAINER_SILENCE_MS: number = 4 * 60_000;

/**
 * Environment names the CLI gets as they are: where it runs, who runs it, how it reaches the
 * network, where it finds its own login.
 */
const CHILD_ENV_NAMES: Set<string> = new Set([
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "TERM",
    "LANG",
    "LC_ALL",
    "SHELL",
    "USER",
    "LOGNAME",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CODEX_HOME",
]);
const CHILD_ENV_PREFIXES: string[] = ["LC_", "XDG_"];

/** The CLI's environment: what it needs to run and find its login, none of this process's keys (TYPESAFE_*, …). */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(env)) {
        if (value !== undefined && (CHILD_ENV_NAMES.has(name) || CHILD_ENV_PREFIXES.some((prefix: string): boolean => name.startsWith(prefix)))) {
            out[name] = value;
        }
    }
    return out;
}

/** The executable's path on PATH (or the path itself when it is one), or undefined. */
export function findOnPath(command: string, path: string | undefined = process.env.PATH): string | undefined {
    const candidates: string[] = command.includes("/") ? [command] : (path ?? "").split(delimiter).filter(Boolean).map((dir: string): string => join(dir, command));
    for (const candidate of candidates) {
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            // not here
        }
    }
    return undefined;
}

/** The permission rule that lets the CLI read the files under `dir` and nothing else (`//` starts an absolute path). */
export function readRuleFor(dir: string): string {
    return `Read(//${realpathSync(dir).replace(/^\/+/, "")}/**)`;
}

/** The coding-agent CLIs a trainer can be: each on its own login, each with its own models. */
export enum TrainerProvider {
    CLAUDE_CODE = "claude-code",
    CODEX = "codex",
}

export interface TrainerModel {
    /** Which CLI `command` is (default: the Claude Code CLI). */
    provider?: TrainerProvider;
    command: string;
    model: string;
    /**
     * How hard it thinks before it answers (Claude Code's `--effort`, Codex's reasoning effort): one of the levels its
     * CLI takes. None: the CLI's own default. Lower answers sooner — a call over its time limit is lost whole.
     */
    effort?: string;
    timeoutMs?: number;
    /** How long its stream may say nothing before the call is given up and asked once more (default TRAINER_SILENCE_MS). */
    silenceMs?: number;
    /**
     * The app's home: where the model a call was answered by is noted (trainer-cli.ts) — Claude Code's `opus` is an
     * alias for its family's latest model, and only the CLI's own stream says which one that is.
     */
    home?: string;
}

export class TrainerError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TrainerError";
    }
}

/**
 * A call cut off at its time limit: nothing of it is kept — its CLI saves no session, and an answer not finished is
 * none. `minutes`: the limit it ran into (a training tells its next attempt so).
 */
export class TrainerTimeoutError extends TrainerError {
    constructor(
        message: string,
        readonly minutes: number
    ) {
        super(message);
        this.name = "TrainerTimeoutError";
    }
}

/** A call whose stream went silent: its connection died, nothing is being answered. */
export class TrainerSilentError extends TrainerError {
    constructor(message: string) {
        super(message);
        this.name = "TrainerSilentError";
    }
}

/**
 * The model declined to answer: its provider's safety check stopped the reply, twice (`askClaude` asks once more). What was
 * being trained stays as it was.
 */
export class TrainerRefusedError extends TrainerError {
    /** `category`: what the check took the request for, in its provider's word, when the CLI says. */
    constructor(message: string = "Claude refused this request: its own safety check stopped the answer", category?: string) {
        super(category ? `${message} (${category})` : message);
        this.name = "TrainerRefusedError";
    }
}

/** Claude Code's effort levels (`claude --effort`), least to most. */
export const CLAUDE_CODE_EFFORTS: string[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * Why a CLI's run failed, in words: over its time limit (`cutOff`: how far it had got, when the caller can tell — its
 * stream's last lines are no reason then, only what it was doing), stopped by the caller, or its exit code with its own
 * last lines, which are the reason.
 */
export function cliFailure(name: string, err: Error, stdout: string, stderr: string, timeoutMs: number, cutOff?: string): TrainerError {
    const e: Error & { killed?: boolean; signal?: string | null; code?: number | string } = err as Error & { killed?: boolean; signal?: string | null; code?: number | string };
    // Stopped by whoever asked (a run's Stop): no time limit ran out.
    if (e.code === "ABORT_ERR" || e.name === "AbortError") {
        return new TrainerError(`${name} was stopped`);
    }
    if (e.killed || e.signal) {
        const minutes: number = Math.round(timeoutMs / 60_000);
        return new TrainerTimeoutError(`${name} stopped (${e.signal ?? "killed"}): over its ${minutes}-minute limit${cutOff ? ` — ${cutOff}` : ""}`, minutes);
    }
    // The command line is not the reason: what the CLI said is.
    const detail: string = (stderr || stdout || "").trim().split("\n").slice(-3).join(" ").slice(0, 300);
    return new TrainerError(`${name} exited with ${String(e.code ?? "an error")}${detail ? `: ${detail}` : ""}`);
}

/**
 * The trainer's answer in the CLI's stream (`--output-format stream-json`): the text of every assistant
 * message after its last tool call, joined. A long answer is cut at the model's output limit and goes
 * on in the next message; the final `result` holds only that last piece — an extractor and a teacher
 * that searched came back as the tail of a string, from which no JSON parses.
 */
export function finalReply(stream: string): string {
    const messages: Array<{ tool: boolean; text: string }> = [];
    let result: { text?: string; error: boolean } | undefined;
    for (const line of stream.split("\n")) {
        if (!line.trim()) {
            continue;
        }
        let event: { type?: string; message?: { content?: Array<{ type?: string; text?: string }> }; result?: unknown; is_error?: boolean };
        try {
            event = JSON.parse(line) as typeof event;
        } catch {
            continue;
        }
        if (event.type === "assistant") {
            const content: Array<{ type?: string; text?: string }> = event.message?.content ?? [];
            messages.push({
                tool: content.some((c: { type?: string }): boolean => c.type === "tool_use"),
                text: content.map((c: { type?: string; text?: string }): string => (c.type === "text" && typeof c.text === "string" ? c.text : "")).join(""),
            });
        } else if (event.type === "result") {
            result = { ...(typeof event.result === "string" ? { text: event.result } : {}), error: event.is_error === true };
        }
    }
    if (result?.error) {
        throw new TrainerError(`claude returned no result: ${String(result.text ?? "").slice(0, 200)}`);
    }
    let lastTool: number = -1;
    messages.forEach((m: { tool: boolean }, i: number): void => {
        if (m.tool) {
            lastTool = i;
        }
    });
    const answer: string = messages
        .slice(lastTool + 1)
        .map((m: { text: string }): string => m.text)
        .join("");
    if (answer.trim()) {
        return answer;
    }
    if (result?.text) {
        return result.text;
    }
    throw new TrainerError("claude returned no result");
}

/**
 * Whether the model declined in this stream: by the events the CLI itself sends (the message's stop reason, its own
 * notice), never by words in a reply or in a file it read.
 */
export function refusedIn(stream: string): boolean {
    return stream.split("\n").some((line: string): boolean => {
        if (!line.includes("refusal")) {
            return false;
        }
        try {
            const event: { type?: unknown; subtype?: unknown; message?: { stop_reason?: unknown }; event?: { delta?: { stop_reason?: unknown } }; stop_reason?: unknown } = JSON.parse(line) as typeof event;
            return (
                (event.type === "system" && typeof event.subtype === "string" && event.subtype.startsWith("model_refusal")) ||
                (event.type === "assistant" && event.message?.stop_reason === "refusal") ||
                (event.type === "stream_event" && event.event?.delta?.stop_reason === "refusal") ||
                (event.type === "result" && event.stop_reason === "refusal")
            );
        } catch {
            return false;
        }
    });
}

/** What the provider's check took a declined request for (`api_refusal_category` of the CLI's own notice), when it says. */
export function refusalCategory(stream: string): string | undefined {
    for (const line of stream.split("\n")) {
        if (!line.includes("api_refusal_category")) {
            continue;
        }
        try {
            const event: { type?: unknown; api_refusal_category?: unknown } = JSON.parse(line) as typeof event;
            if (event.type === "system" && typeof event.api_refusal_category === "string" && /^[\w -]{1,60}$/.test(event.api_refusal_category)) {
                return event.api_refusal_category.replace(/_/g, " ");
            }
        } catch {
            // not an event
        }
    }
    return undefined;
}

/** The reply holds the object asked for: one declined part way, or explained in words, does not. */
function holdsObject(text: string): boolean {
    try {
        parseJsonObject(text);
        return true;
    } catch {
        return false;
    }
}

/** How far a call cut off at its time limit had got, by its stream: whether any of its answer was written. */
export function cutOffAt(stream: string): string {
    let answering: boolean = false;
    for (const line of stream.split("\n")) {
        if (!line.includes('"assistant"')) {
            continue;
        }
        try {
            const event: { type?: string; message?: { content?: Array<{ type?: string; text?: string }> } } = JSON.parse(line) as {
                type?: string;
                message?: { content?: Array<{ type?: string; text?: string }> };
            };
            if (event.type === "assistant") {
                const content: Array<{ type?: string; text?: string }> = event.message?.content ?? [];
                // After a tool call it reads on: only text after its last one is its answer.
                answering = content.some((c: { type?: string }): boolean => c.type === "tool_use")
                    ? false
                    : answering || content.some((c: { type?: string; text?: string }): boolean => c.type === "text" && typeof c.text === "string" && c.text.trim() !== "");
            }
        } catch {
            // not an event
        }
    }
    return answering ? "its answer was cut off part way" : "it was still reading and thinking: none of its answer was written";
}

/**
 * The model a call ran with, as the CLI's stream says at its start (`{"type":"system","subtype":"init","model":…}`): the
 * one a model alias stood for. Undefined when the stream names none.
 */
export function streamModel(stream: string): string | undefined {
    for (const line of stream.split("\n")) {
        // The start event is among the first lines: not worth parsing a stream of MBs for.
        if (!line.includes('"init"')) {
            continue;
        }
        try {
            const event: { type?: unknown; subtype?: unknown; model?: unknown } = JSON.parse(line) as { type?: unknown; subtype?: unknown; model?: unknown };
            if (event.type === "system" && event.subtype === "init" && typeof event.model === "string" && event.model.trim()) {
                return event.model.trim();
            }
        } catch {
            // not an event
        }
    }
    return undefined;
}

/**
 * The model one of the CLI's aliases stands for now (`opus`: its family's latest), asked of the CLI itself: it has no
 * list of them, but a run says its model at its very start — so one is begun, in an empty directory with no tools, and
 * ended as soon as it has (under a second; nothing is answered). Undefined when it does not say within `timeoutMs`.
 */
export function claudeModelFor(command: string, alias: string, timeoutMs: number = 20_000): Promise<string | undefined> {
    const found: string | undefined = findOnPath(command);
    if (!found) {
        return Promise.resolve(undefined);
    }
    const dir: string = mkdtempSync(join(tmpdir(), "ibgamer-claude-model-"));
    return new Promise<string | undefined>((resolve: (model: string | undefined) => void): void => {
        const child: ReturnType<typeof spawn> = spawn(found, ["-p", "--output-format", "stream-json", "--verbose", "--model", alias, "--tools", "", "--strict-mcp-config", "--no-session-persistence"], {
            cwd: dir,
            env: childEnv(),
            stdio: ["pipe", "pipe", "ignore"],
        });
        let stream: string = "";
        let done: boolean = false;
        const finish: (model: string | undefined) => void = (model: string | undefined): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            child.kill("SIGTERM");
            rmSync(dir, { recursive: true, force: true });
            resolve(model);
        };
        const timer: NodeJS.Timeout = setTimeout((): void => finish(undefined), timeoutMs);
        child.stdout?.on("data", (chunk: Buffer): void => {
            // Its start event is the first thing it says: a few lines are all that is read.
            stream = (stream + chunk.toString("utf-8")).slice(0, 64 * 1024);
            const model: string | undefined = streamModel(stream.slice(0, stream.lastIndexOf("\n") + 1));
            if (model !== undefined) {
                finish(model);
            }
        });
        child.on("error", (): void => finish(undefined));
        child.on("close", (): void => finish(streamModel(stream)));
        child.stdin?.on("error", (): void => undefined);
        child.stdin?.end("ok");
    });
}

/**
 * Asks the CLI, in `workDir`; returns its final text. `onModel`: told the model the call ran with, when the CLI says. A
 * call whose connection died (its stream silent) is asked once more: it had answered nothing. So is a declined one: the
 * check does not judge the same words the same way every time (a tuning declined on 2026-12-31 was answered word for word
 * the same twice after). Declined twice, it is not asked again.
 */
export async function askClaude(trainer: TrainerModel, prompt: string, workDir: string, signal?: AbortSignal, onModel?: (model: string) => void): Promise<string> {
    try {
        return await askClaudeOnce(trainer, prompt, workDir, signal, onModel);
    } catch (err: unknown) {
        if (!(err instanceof TrainerSilentError || err instanceof TrainerRefusedError) || signal?.aborted) {
            throw err;
        }
        return askClaudeOnce(trainer, prompt, workDir, signal, onModel);
    }
}

function askClaudeOnce(trainer: TrainerModel, prompt: string, workDir: string, signal?: AbortSignal, onModel?: (model: string) => void): Promise<string> {
    const command: string | undefined = findOnPath(trainer.command);
    if (!command) {
        return Promise.reject(new TrainerError(`The Claude Code CLI (${trainer.command}) is not installed: training needs it`));
    }
    return new Promise<string>((resolve: (text: string) => void, reject: (err: Error) => void): void => {
        const silenceMs: number = trainer.silenceMs ?? TRAINER_SILENCE_MS;
        let silent: boolean = false;
        const child: ReturnType<typeof execFile> = execFile(
            command,
            [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                // Every piece as it comes, so that a call at work is told from a dead one.
                "--include-partial-messages",
                "--model",
                trainer.model,
                ...(trainer.effort ? ["--effort", trainer.effort] : []),
                "--tools",
                "Read",
                "--allowedTools",
                readRuleFor(workDir),
                "--strict-mcp-config",
                "--no-session-persistence",
            ],
            { cwd: workDir, timeout: trainer.timeoutMs ?? DEFAULT_TRAINER_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, env: childEnv(), ...(signal ? { signal } : {}) },
            (err: Error | null, stdout: string, stderr: string): void => {
                clearTimeout(watch);
                // Said at the call's start: a call that failed later (over its time) ran with it too.
                const model: string | undefined = onModel ? streamModel(stdout ?? "") : undefined;
                if (model !== undefined) {
                    try {
                        onModel?.(model);
                    } catch {
                        // noting it must not fail the call
                    }
                }
                if (err && silent) {
                    reject(new TrainerSilentError(`claude said nothing for ${Math.round(silenceMs / 1000)} s: its connection was lost`));
                    return;
                }
                // Stopped, or over its time: that is why there is no answer, whatever came before it.
                const ended: boolean = !err || typeof (err as Error & { code?: unknown }).code === "number";
                const refused: boolean = ended && refusedIn(stdout ?? "");
                if (err && refused) {
                    reject(new TrainerRefusedError(undefined, refusalCategory(stdout ?? "")));
                    return;
                }
                if (err) {
                    reject(cliFailure("claude", err, stdout, stderr, trainer.timeoutMs ?? DEFAULT_TRAINER_TIMEOUT_MS, cutOffAt(stdout ?? "")));
                    return;
                }
                try {
                    const reply: string = finalReply(stdout);
                    // Another model may have answered in its place: that answer counts.
                    if (refused && !holdsObject(reply)) {
                        reject(new TrainerRefusedError(undefined, refusalCategory(stdout ?? "")));
                        return;
                    }
                    resolve(reply);
                } catch (e: unknown) {
                    reject(refused ? new TrainerRefusedError(undefined, refusalCategory(stdout ?? "")) : e instanceof TrainerError ? e : new TrainerError("claude's output was not a stream of JSON events"));
                }
            }
        );
        const giveUp: () => void = (): void => {
            silent = true;
            child.kill("SIGTERM");
        };
        let watch: NodeJS.Timeout = setTimeout(giveUp, silenceMs);
        child.stdout?.on("data", (): void => {
            clearTimeout(watch);
            watch = setTimeout(giveUp, silenceMs);
        });
        child.stdin?.on("error", (): void => undefined);
        child.stdin?.end(prompt);
    });
}

/**
 * Where the braces opened at `start` close, reading as JSON does: a brace inside a string (an extractor's source)
 * is not counted, nor is an escaped quote taken for the string's end; -1 when they never close (prose, a cut reply).
 */
function closingBrace(text: string, start: number): number {
    let depth: number = 0;
    let inString: boolean = false;
    for (let i: number = start; i < text.length; i++) {
        const c: string = text[i];
        if (inString) {
            if (c === "\\") {
                i++;
            } else if (c === '"') {
                inString = false;
            }
        } else if (c === '"') {
            inString = true;
        } else if (c === "{") {
            depth++;
        } else if (c === "}" && --depth === 0) {
            return i;
        }
    }
    return -1;
}

/**
 * Whether the brace at `start` opens as a JSON object does: `{"key":`, whitespace between allowed — a key and its colon,
 * not a quote alone: prose quoting a brace (`I escaped the "{" character.`) opens no object, and the answer after it is taken.
 */
function opensObject(text: string, start: number): boolean {
    const opening: RegExp = /\{\s*"(?:[^"\\\n]|\\.)*"\s*:/y;
    opening.lastIndex = start;
    return opening.test(text);
}

/**
 * The JSON object in a model's reply: a fence or sentences around it are dropped, braces of their own among them
 * ("the state {dx, air}", before the object or after it). Of the top-level balanced spans that parse to an object,
 * the largest. None parses: the error of the largest span that did not (a malformed answer) — or, where a brace
 * never closes, that the reply holds no complete object (an answer cut off at the output limit), with that error.
 * A brace that never closes and opens as an object does (`{"key":`) is the answer cut off: the reply holds no complete
 * object whatever came before it (an example in the prose is not the answer), and no span inside it is taken — the
 * scan for the next brace goes on inside its strings, where an extractor's `memory.seen || {}` once parsed and passed
 * for the answer.
 */
export function parseJsonObject(text: string): Record<string, unknown> {
    if (text.indexOf("{") < 0) {
        throw new TrainerError("the reply holds no JSON object");
    }
    let best: { value: Record<string, unknown>; length: number } | undefined;
    let failed: { error: Error; length: number } | undefined;
    let unclosed: boolean = false;
    /** An answer cut off was met: every span after it is inside it. */
    let cut: boolean = false;
    for (let start: number = text.indexOf("{"); start >= 0; ) {
        const end: number = closingBrace(text, start);
        if (end < 0) {
            // An opening brace that never closes is prose, or a cut answer: the next one may start the object.
            unclosed = true;
            cut ||= opensObject(text, start);
            start = text.indexOf("{", start + 1);
            continue;
        }
        const length: number = end + 1 - start;
        try {
            const value: unknown = JSON.parse(text.slice(start, end + 1));
            if (!cut && value && typeof value === "object" && !Array.isArray(value) && length > (best?.length ?? 0)) {
                best = { value: value as Record<string, unknown>, length };
            }
        } catch (err: unknown) {
            if (length > (failed?.length ?? 0)) {
                failed = { error: err instanceof Error ? err : new Error(String(err)), length };
            }
        }
        // The braces inside a span are its own: an object nested in a malformed answer is not the answer.
        start = text.indexOf("{", end + 1);
    }
    if (best && !cut) {
        return best.value;
    }
    if (unclosed || !failed) {
        throw new TrainerError(`the reply holds no complete JSON object${failed ? ` (${failed.error.message})` : ""}`);
    }
    throw failed.error;
}
