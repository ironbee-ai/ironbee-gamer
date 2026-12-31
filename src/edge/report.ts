/** The tester's report as files beside its pictures: `edge-report.json`, and `edge-report.md` for a person. */

import { EdgeFinding, EdgeReport, EdgeResult, EdgeShot, EdgeVerdict, Severity } from "./types";

import { renameSync, writeFileSync } from "fs";
import path from "path";

export const REPORT_FILE: string = "edge-report.md";

/** Each verdict in words, in the order a report lists them. */
export const VERDICT_WORDS: Record<EdgeVerdict, string> = {
    [EdgeVerdict.BUG]: "faults found",
    [EdgeVerdict.UNCLEAR]: "cannot be told",
    [EdgeVerdict.OK]: "right",
    [EdgeVerdict.IMPOSSIBLE]: "the game does not let it happen",
    [EdgeVerdict.MISSED]: "not reached",
    [EdgeVerdict.FAILED]: "could not be tried or judged",
};

/** How sure a finding is, from its second try. */
export function againWords(f: EdgeFinding): string {
    return f.again === true ? "seen twice" : f.again === false ? "seen once, not the second time" : "seen once";
}

/** A judgement with no fault of low severity in it: one whose every fault was low is right, its words about them gone. */
export function withoutLow<T extends { verdict: EdgeVerdict; seen: string; findings: EdgeFinding[] }>(judged: T): T {
    const findings: EdgeFinding[] = judged.findings.filter((f: EdgeFinding): boolean => f.severity !== Severity.LOW);
    if (findings.length === judged.findings.length) {
        return judged;
    }
    return { ...judged, findings, ...(findings.length === 0 && judged.verdict === EdgeVerdict.BUG ? { verdict: EdgeVerdict.OK, seen: "" } : {}) };
}

/** A report kept from a test that had them, without its faults of low severity. */
export function reportWithoutLow(report: EdgeReport): EdgeReport {
    return { ...report, results: report.results.map((r: EdgeResult): EdgeResult => withoutLow(r)) };
}

function resultText(r: EdgeResult): string {
    const pictures: EdgeShot[] = r.findings.length ? r.shots.filter((s: EdgeShot): boolean => r.findings.some((f: EdgeFinding): boolean => f.shot === s.file)) : [];
    const shown: EdgeShot[] = pictures.length ? pictures : r.shots.filter((s: EdgeShot): boolean => r.happenedAtMs !== undefined && s.gameMs >= r.happenedAtMs).slice(0, 1);
    return [
        `### ${r.title}`,
        "",
        `**${VERDICT_WORDS[r.verdict]}** (${r.area}, seed ${r.seed}, tried ${r.tries === 1 ? "once" : `${r.tries} times`}${r.happenedAtMs !== undefined ? `, happened at ${(r.happenedAtMs / 1000).toFixed(1)} s` : ""})`,
        "",
        `How: ${r.how}  `,
        `Should: ${r.expected}  `,
        ...(r.seen ? [`Seen: ${r.seen}`] : []),
        ...r.findings.flatMap((f: EdgeFinding): string[] => ["", `- **${f.severity} ${f.kind}** (${againWords(f)}): ${f.what}${f.expected ? ` Expected: ${f.expected}` : ""}${f.clip ? ` ([video](${f.clip.file}))` : ""}`]),
        ...(shown.length ? ["", ...shown.map((s: EdgeShot): string => `![${s.label.replace(/[[\]]/g, "")}](${s.file})`)] : []),
        "",
    ].join("\n");
}

export function reportText(report: EdgeReport): string {
    const of: (v: EdgeVerdict) => EdgeResult[] = (v: EdgeVerdict): EdgeResult[] => report.results.filter((r: EdgeResult): boolean => r.verdict === v);
    const verdicts: EdgeVerdict[] = (Object.keys(VERDICT_WORDS) as EdgeVerdict[]).filter((v: EdgeVerdict): boolean => of(v).length > 0);
    return [
        `# ${report.gameName}: edge cases`,
        "",
        report.understood,
        "",
        `${report.results.length} tried${report.stopped ? " (stopped before the end)" : ""}: ${verdicts.map((v: EdgeVerdict): string => `${of(v).length} ${VERDICT_WORDS[v]}`).join(", ") || "none"}.`,
        "",
        ...verdicts.flatMap((v: EdgeVerdict): string[] => [`## ${VERDICT_WORDS[v].charAt(0).toUpperCase()}${VERDICT_WORDS[v].slice(1)}`, "", ...of(v).map(resultText)]),
        ...(report.untried.length ? ["## Not tried", "", ...report.untried.map((t: string): string => `- ${t}`), ""] : []),
    ].join("\n");
}

export function writeReport(dir: string, report: EdgeReport): void {
    const files: Array<[string, string]> = [
        ["edge-report.json", `${JSON.stringify(report, null, 1)}\n`],
        [REPORT_FILE, reportText(report)],
    ];
    for (const [name, text] of files) {
        const draft: string = path.join(dir, `${name}.tmp`);
        writeFileSync(draft, text);
        renameSync(draft, path.join(dir, name));
    }
}
