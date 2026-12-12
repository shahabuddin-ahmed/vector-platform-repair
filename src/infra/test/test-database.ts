import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WRITER_FENCE_FUNCTION } from "../../constant/database.ts";

// Helpers for integration tests. They only ever use a database in a new temporary folder.

// VECTOR_CLI runs the same tests against another copy, such as test/fixtures/baseline/cli.mjs
const CLI_PATH = resolve(process.env.VECTOR_CLI || join(import.meta.dirname, "../../cli.mjs"));
// The supplied command line, to see what an old process does to a database the repaired one has upgraded
const BASELINE_CLI_PATH = resolve(import.meta.dirname, "../../../test/fixtures/baseline/cli.mjs");
const LEGACY_DATABASE_PATH = resolve(import.meta.dirname, "../../../fixtures/legacy.sqlite");
const FAULT_SETTING_PREFIX = "ASSESSMENT_";
// Well above the database lock timeout, so only a stuck command reaches it
const COMMAND_TIMEOUT_MS = 30_000;

export interface TestDatabase {
    path: string;
    remove: () => void;
}

export interface CommandResult {
    exitStatus: number | null;
    output: Record<string, unknown>;
}

export const TEST_ACCOUNT = { tenant_id: "a", account_id: "wallet" };

// What the balance command answers for these amounts
export const balanceOf = (available: number, reserved = 0, spent = 0) => ({
    ok: true,
    credits: available,
    available,
    reserved,
    spent,
});

// How a reserve answered, on one line that reads well in a failure message
export const answerOf = ({ exitStatus, output }: CommandResult): string => {
    const answer = output.ok === true ? `reserved, credits ${output.credits}` : output.code;
    return `${exitStatus} ${answer ?? output.noResult}`;
};

export const createTestDatabase = (): TestDatabase => {
    const folder = mkdtempSync(join(tmpdir(), "vector-test-"));
    return {
        path: join(folder, "test.sqlite"),
        remove: () => rmSync(folder, { recursive: true, force: true }),
    };
};

// A copy of the supplied legacy database. The original is never opened.
export const createLegacyCopy = (): TestDatabase => {
    const database = createTestDatabase();
    copyFileSync(LEGACY_DATABASE_PATH, database.path);
    return database;
};

export const hashOf = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

// Reads without being able to change anything. The rows are plain objects, so a test can compare them with literals.
export const rowsOf = (path: string, sql: string): Record<string, unknown>[] => {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
        return database
            .prepare(sql)
            .all()
            .map((row) => ({ ...row }));
    } finally {
        database.close();
    }
};

export const versionOf = (path: string): unknown => rowsOf(path, "PRAGMA user_version")[0]?.user_version;

// Changes a database the way an older program or a person could have, for the damaged-data tests
export const tamper = (path: string, sql: string): void => {
    const database = new DatabaseSync(path);
    try {
        database.exec(sql);
    } finally {
        database.close();
    }
};

// The same, by a person who defines the fence function on purpose, so it can damage an upgraded database
export const tamperPastFence = (path: string, sql: string): void => {
    const database = new DatabaseSync(path);
    try {
        database.function(WRITER_FENCE_FUNCTION, () => 1);
        database.exec(sql);
    } finally {
        database.close();
    }
};

// Everything the three tables hold, in a fixed order, to compare a database before and after
export const dumpOf = (path: string) => ({
    accounts: rowsOf(path, "SELECT * FROM accounts ORDER BY tenant, account"),
    reservations: rowsOf(path, "SELECT * FROM reservations ORDER BY tenant, account, request_id"),
    results: rowsOf(path, "SELECT * FROM results ORDER BY rowid"),
});

// A test sets its own fault controls and never inherits the ones left in the shell
const environmentWith = (settings: Record<string, string>): NodeJS.ProcessEnv => {
    const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith(FAULT_SETTING_PREFIX));
    return { ...Object.fromEntries(inherited), ...settings };
};

const runCli = (
    cliPath: string,
    databasePath: string,
    command: unknown,
    settings: Record<string, string>,
    killAfterMs?: number
): Promise<CommandResult> =>
    new Promise((done, fail) => {
        const child = spawn(process.execPath, [cliPath, databasePath], {
            env: environmentWith(settings),
            timeout: COMMAND_TIMEOUT_MS,
            killSignal: "SIGKILL",
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
        child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
        const crash = killAfterMs === undefined ? undefined : setTimeout(() => child.kill("SIGKILL"), killAfterMs);
        child.on("error", fail);
        child.on("close", (exitStatus) => {
            clearTimeout(crash);
            try {
                done({ exitStatus, output: JSON.parse(stdout) });
            } catch {
                // Resolve rather than fail, so a test waits for every process before it removes the database
                done({ exitStatus, output: { noResult: stderr || stdout } });
            }
        });
        child.stdin.end(typeof command === "string" ? command : JSON.stringify(command));
    });

// One command in its own process, as a caller runs it. Commands started together compete for the database.
// A string is sent as it is, so a test can send text that is not JSON; anything else is sent as JSON.
// With killAfterMs the process is killed that long after it starts, like a crash: its exit status is then null.
export const runCommand = (
    databasePath: string,
    command: unknown,
    settings: Record<string, string> = {},
    killAfterMs?: number
): Promise<CommandResult> => runCli(CLI_PATH, databasePath, command, settings, killAfterMs);

// The same, with the supplied command line instead of the repaired one
export const runBaselineCommand = (
    databasePath: string,
    command: unknown,
    settings: Record<string, string> = {}
): Promise<CommandResult> => runCli(BASELINE_CLI_PATH, databasePath, command, settings);
