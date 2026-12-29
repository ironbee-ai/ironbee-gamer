import { readTestSettings, writeTestSettings } from "../../../src/config/settings";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";

describe("the tests' settings", () => {
    it("have small faults off until they are turned on, and leave the file's other settings as they are", () => {
        const home: string = mkdtempSync(path.join(tmpdir(), "ibgamer-settings-"));
        try {
            expect(readTestSettings(home)).toEqual({ lowFaults: false });
            writeFileSync(path.join(home, "settings.json"), JSON.stringify({ trainer: { provider: "codex", model: "x" }, tests: { lowFaults: "yes" } }));
            expect(readTestSettings(home)).toEqual({ lowFaults: false });
            writeTestSettings(home, { lowFaults: true });
            expect(readTestSettings(home)).toEqual({ lowFaults: true });
            expect(JSON.parse(readFileSync(path.join(home, "settings.json"), "utf-8"))).toEqual({ trainer: { provider: "codex", model: "x" }, tests: { lowFaults: true } });
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
