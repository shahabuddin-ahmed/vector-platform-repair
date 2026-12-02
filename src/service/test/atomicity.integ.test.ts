import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    answerOf,
    balanceOf,
    createTestDatabase,
    runCommand,
    TEST_ACCOUNT,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

// The command line waits this long for a lock before it gives up
const LOCK_TIMEOUT_MS = 10_000;

describe("failed and interrupted commands", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        const created = await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
        assert.deepEqual(created.output, { ok: true, credits: 100 });
    });

    afterEach(() => database.remove());

    const reserve = (amount: number, settings: Record<string, string> = {}, killAfterMs?: number) =>
        runCommand(
            database.path,
            { op: "reserve", ...TEST_ACCOUNT, request_id: "r1", idempotency_key: "k1", amount },
            settings,
            killAfterMs
        );

    const settle = (actualUsage: number, settings: Record<string, string> = {}) =>
        runCommand(
            database.path,
            { op: "settle", ...TEST_ACCOUNT, request_id: "r1", idempotency_key: "s1", actual_usage: actualUsage },
            settings
        );

    const balance = async () => (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output;

    it("undoes a reserve that fails after the account update", async () => {
        const failed = await reserve(40, { ASSESSMENT_FAIL_AT: "after-account-update" });

        assert.deepEqual(
            { exitStatus: failed.exitStatus, output: failed.output, balance: await balance() },
            {
                exitStatus: 2,
                output: { ok: false, code: "ERROR", detail: "INJECTED_FAILURE:after-account-update" },
                balance: balanceOf(100),
            }
        );

        const retried = await reserve(40);
        assert.deepEqual(
            { answer: answerOf(retried), balance: await balance() },
            { answer: "0 reserved, credits 60", balance: balanceOf(60, 40) }
        );
    });

    it("undoes a settle that fails after the account update", async () => {
        await reserve(70);
        const failed = await settle(30, { ASSESSMENT_FAIL_AT: "after-account-update" });

        assert.deepEqual(
            { exitStatus: failed.exitStatus, output: failed.output, balance: await balance() },
            {
                exitStatus: 2,
                output: { ok: false, code: "ERROR", detail: "INJECTED_FAILURE:after-account-update" },
                balance: balanceOf(30, 70),
            }
        );

        const retried = await settle(30);
        assert.deepEqual(
            { exitStatus: retried.exitStatus, output: retried.output, balance: await balance() },
            { exitStatus: 0, output: { ok: true, credits: 70 }, balance: balanceOf(70, 0, 30) }
        );
    });

    it("undoes a reserve whose result cannot be stored", async () => {
        const refusing = new DatabaseSync(database.path);
        const reservationCount = () => {
            const row = refusing.prepare("SELECT count(*) AS n FROM reservations").get() as { n: number };
            return row.n;
        };
        try {
            refusing.exec(
                "CREATE TRIGGER refuse_results BEFORE INSERT ON results BEGIN SELECT RAISE(ABORT, 'result write refused'); END"
            );
            const failed = await reserve(40);

            assert.deepEqual(
                {
                    exitStatus: failed.exitStatus,
                    output: failed.output,
                    balance: await balance(),
                    reservations: reservationCount(),
                },
                {
                    exitStatus: 2,
                    output: { ok: false, code: "ERROR", detail: "result write refused" },
                    balance: balanceOf(100),
                    reservations: 0,
                }
            );

            refusing.exec("DROP TRIGGER refuse_results");
            const retried = await reserve(40);
            assert.deepEqual(
                { answer: answerOf(retried), balance: await balance() },
                { answer: "0 reserved, credits 60", balance: balanceOf(60, 40) }
            );
        } finally {
            refusing.close();
        }
    });

    it("keeps a reserve whose response is lost, and answers the retry without charging again", async () => {
        const lost = await reserve(40, { ASSESSMENT_FAIL_AT: "after-result-before-response" });

        assert.deepEqual(
            { exitStatus: lost.exitStatus, balance: await balance() },
            { exitStatus: 86, balance: balanceOf(60, 40) }
        );

        const retried = await reserve(40);
        assert.deepEqual(
            { answer: answerOf(retried), balance: await balance() },
            { answer: "0 reserved, credits 60", balance: balanceOf(60, 40) }
        );
    });

    it("keeps a settle whose response is lost", async () => {
        await reserve(70);
        const lost = await settle(30, { ASSESSMENT_FAIL_AT: "after-result-before-response" });

        // Answering the retry of a settle without charging again comes with the settlement fixes
        assert.deepEqual(
            { exitStatus: lost.exitStatus, balance: await balance() },
            { exitStatus: 86, balance: balanceOf(70, 0, 30) }
        );
    });

    it("leaves nothing behind when a process is killed during a command", async () => {
        const killed = await reserve(40, { ASSESSMENT_DELAY_MS: "2000" }, 500);

        assert.deepEqual(
            { exitStatus: killed.exitStatus, balance: await balance() },
            { exitStatus: null, balance: balanceOf(100) }
        );

        const retried = await reserve(40);
        assert.deepEqual(
            { answer: answerOf(retried), balance: await balance() },
            { answer: "0 reserved, credits 60", balance: balanceOf(60, 40) }
        );
    });

    it("answers BUSY, and changes nothing, when another writer holds the lock past the timeout", async () => {
        const holder = new DatabaseSync(database.path);
        holder.exec("BEGIN IMMEDIATE");
        let blocked;
        let waited;
        try {
            const started = Date.now();
            blocked = await reserve(40);
            waited = Date.now() - started;
        } finally {
            holder.exec("ROLLBACK");
            holder.close();
        }

        assert.deepEqual(
            {
                exitStatus: blocked.exitStatus,
                output: blocked.output,
                waitedForTimeout: waited >= LOCK_TIMEOUT_MS - 500,
                balance: await balance(),
            },
            { exitStatus: 2, output: { ok: false, code: "BUSY" }, waitedForTimeout: true, balance: balanceOf(100) }
        );

        const retried = await reserve(40);
        assert.deepEqual(
            { answer: answerOf(retried), balance: await balance() },
            { answer: "0 reserved, credits 60", balance: balanceOf(60, 40) }
        );
    });
});
