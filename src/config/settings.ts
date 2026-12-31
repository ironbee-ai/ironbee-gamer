/** What a person set in the UI, kept in `<home>/settings.json` beside the trainer's choice (train/trainer-cli.ts). */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";

export interface TestSettings {
    /** Tests report faults of low severity too. Off until it is turned on. */
    lowFaults: boolean;
}

function readAll(home: string): Record<string, unknown> {
    try {
        const read: unknown = JSON.parse(readFileSync(join(home, "settings.json"), "utf-8"));
        return read && typeof read === "object" && !Array.isArray(read) ? (read as Record<string, unknown>) : {};
    } catch {
        return {}; // none yet
    }
}

export function readTestSettings(home: string): TestSettings {
    const tests: unknown = readAll(home).tests;
    return { lowFaults: Boolean(tests && typeof tests === "object" && (tests as Record<string, unknown>).lowFaults === true) };
}

export function writeTestSettings(home: string, settings: TestSettings): void {
    const file: string = join(home, "settings.json");
    mkdirSync(dirname(file), { recursive: true });
    const draft: string = `${file}.${process.pid}.tmp`;
    writeFileSync(draft, `${JSON.stringify({ ...readAll(home), tests: { lowFaults: settings.lowFaults } }, null, 2)}\n`);
    renameSync(draft, file);
}
