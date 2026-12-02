import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    answerOf,
    balanceOf,
    createTestDatabase,
    runCommand,
    TEST_ACCOUNT,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

// Each process pauses after reading the balance. Both read it before either writes, unless one starts
// more than this late: far longer than a process takes to start, so the race happens every time.
const OVERLAP_DELAY_MS = "1000";

describe("competing commands", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        const created = await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
        assert.deepEqual(created.output, { ok: true, credits: 100 });
    });

    afterEach(() => database.remove());

    const reserve = (requestId: string, amount: number, delayMs: string, idempotencyKey = `key-${requestId}`) =>
        runCommand(
            database.path,
            { op: "reserve", ...TEST_ACCOUNT, request_id: requestId, idempotency_key: idempotencyKey, amount },
            { ASSESSMENT_DELAY_MS: delayMs }
        );

    const balance = async () => (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output;

    it("lets only one of two processes reserve 70 of 100 credits", async () => {
        const results = await Promise.all([reserve("r1", 70, OVERLAP_DELAY_MS), reserve("r2", 70, OVERLAP_DELAY_MS)]);

        // One comparison, so a failure shows both answers and the balance they left behind
        assert.deepEqual(
            { answers: results.map(answerOf).sort(), balance: await balance() },
            { answers: ["0 INSUFFICIENT", "0 reserved, credits 30"], balance: balanceOf(30, 70) }
        );
    });

    it("lets only one of ten processes reserve 70 of 100 credits", async () => {
        const results = await Promise.all(Array.from({ length: 10 }, (_, n) => reserve(`r${n}`, 70, OVERLAP_DELAY_MS)));

        assert.deepEqual(
            { answers: results.map(answerOf).sort(), balance: await balance() },
            {
                answers: [...Array(9).fill("0 INSUFFICIENT"), "0 reserved, credits 30"].sort(),
                balance: balanceOf(30, 70),
            }
        );
    });

    it("queues ten processes that each hold the database for 200 ms", async () => {
        const processes = 10;
        const pauseMs = 200;

        const started = Date.now();
        const results = await Promise.all(
            Array.from({ length: processes }, (_, n) => reserve(`r${n}`, 10, String(pauseMs)))
        );
        const elapsed = Date.now() - started;

        assert.deepEqual(
            { notReserved: results.filter(({ output }) => output.ok !== true).map(answerOf), balance: await balance() },
            { notReserved: [], balance: balanceOf(0, 100) }
        );
        // Processes that wait for each other take at least the sum of their pauses. Overlapping ones do not.
        assert.ok(elapsed >= processes * pauseMs, `took ${elapsed} ms: the processes overlapped`);
    });

    it("charges once when the same command arrives twice at once", async () => {
        const results = await Promise.all([
            reserve("r1", 40, OVERLAP_DELAY_MS, "key-1"),
            reserve("r1", 40, OVERLAP_DELAY_MS, "key-1"),
        ]);

        assert.deepEqual(
            { answers: results.map(answerOf), balance: await balance() },
            { answers: ["0 reserved, credits 60", "0 reserved, credits 60"], balance: balanceOf(60, 40) }
        );
    });

    it("answers a balance read with the committed state while a write is paused", async () => {
        let writeDone = false;
        const writing = reserve("r1", 40, OVERLAP_DELAY_MS).then(() => (writeDone = true));
        await sleep(200);

        const duringWrite = await balance();
        const stillWriting = !writeDone;
        await writing;

        assert.deepEqual(
            { duringWrite, stillWriting, afterWrite: await balance() },
            { duringWrite: balanceOf(100), stillWriting: true, afterWrite: balanceOf(60, 40) }
        );
    });
});

describe("first commands on a new database", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createTestDatabase();
    });

    afterEach(() => database.remove());

    // The original fails this in about one run in ten (a duplicate-account error), so it guards the repair
    // rather than proving the defect on every run.
    it("lets eight processes initialise the same account at once", async () => {
        const results = await Promise.all(
            Array.from({ length: 8 }, () => runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 }))
        );

        assert.deepEqual(
            results.map(({ exitStatus, output }) => ({ exitStatus, output })),
            Array(8).fill({ exitStatus: 0, output: { ok: true, credits: 100 } })
        );
    });
});
