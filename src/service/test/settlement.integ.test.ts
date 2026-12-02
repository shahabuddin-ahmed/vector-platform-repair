import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    answerOf,
    balanceOf,
    createLegacyCopy,
    createTestDatabase,
    dumpOf,
    hashOf,
    rowsOf,
    runCommand,
    tamper,
    TEST_ACCOUNT,
    versionOf,
    type CommandResult,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

// A settlement key can be left out, sent as null, or be text
type Key = string | null | undefined;

const KEYS: Key[] = [undefined, null, "s1", "s2"];
const describeKey = (key: Key): string => (key === undefined ? "no key" : key === null ? "a null key" : `key ${key}`);

const LEGACY_A = { tenant_id: "legacy-a", account_id: "wallet" };
const LEGACY_B = { tenant_id: "legacy-b", account_id: "wallet" };

// The wallet holds 100: reserving 70 leaves 30 available, and settling with usage U leaves 100 - U available
const SETTLED_30 = { ok: true, credits: 70 };

describe("settlement of a reservation", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
        await reserve("r1", "k1", 70);
    });

    afterEach(() => database.remove());

    const reserve = (requestId: string, key: string, amount: number) =>
        runCommand(database.path, {
            op: "reserve",
            ...TEST_ACCOUNT,
            request_id: requestId,
            idempotency_key: key,
            amount,
        });

    const settle = (usage: number, key?: Key, requestId = "r1", settings: Record<string, string> = {}) =>
        runCommand(
            database.path,
            {
                op: "settle",
                ...TEST_ACCOUNT,
                request_id: requestId,
                actual_usage: usage,
                ...(key === undefined ? {} : { idempotency_key: key }),
            },
            settings
        );

    const balance = async () => (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output;

    const settlementRows = (usage: number) =>
        rowsOf(database.path, `SELECT count(*) AS n FROM results WHERE payload = '["settle","r1",${usage}]'`);

    it("turns 100 credits, reserve 70 and settle 30 into available 70, reserved 0, spent 30", async () => {
        const settled = await settle(30, "s1");

        assert.deepEqual(
            { settled, balance: await balance() },
            { settled: { exitStatus: 0, output: SETTLED_30 }, balance: balanceOf(70, 0, 30) }
        );
    });

    describe("sent again with the same usage", () => {
        for (const first of KEYS.slice(0, 3)) {
            for (const second of KEYS) {
                it(`answers the first settlement again when ${describeKey(first)} is followed by ${describeKey(second)}`, async () => {
                    const firstAnswer = await settle(30, first);
                    const secondAnswer = await settle(30, second);
                    // Whatever key the second one carried is bound now, and answers the same
                    const thirdAnswer = await settle(30, second);

                    assert.deepEqual(
                        {
                            answers: [firstAnswer, secondAnswer, thirdAnswer].map(({ exitStatus, output }) => ({
                                exitStatus,
                                output,
                            })),
                            balance: await balance(),
                            // One row for the first settlement, and one more for a key that was new
                            stored: settlementRows(30),
                        },
                        {
                            answers: Array(3).fill({ exitStatus: 0, output: SETTLED_30 }),
                            balance: balanceOf(70, 0, 30),
                            stored: [{ n: typeof second === "string" && second !== first ? 2 : 1 }],
                        }
                    );
                });
            }
        }
    });

    describe("sent again with other usage", () => {
        for (const first of KEYS.slice(0, 3)) {
            for (const second of KEYS) {
                it(`rejects it when ${describeKey(first)} is followed by ${describeKey(second)}, and changes nothing`, async () => {
                    await settle(30, first);
                    const before = dumpOf(database.path);

                    const changed = await settle(10, second);

                    assert.deepEqual(
                        { answer: answerOf(changed), data: dumpOf(database.path), balance: await balance() },
                        { answer: "2 CONFLICT", data: before, balance: balanceOf(70, 0, 30) }
                    );
                });
            }
        }
    });

    it("never charges twice, whatever order keys and usage come in", async () => {
        // Fixed seed: the same ten sequences every run
        let seed = 20261202;
        const pick = <T>(choices: T[]): T => {
            seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
            return choices[(seed >>> 8) % choices.length] as T;
        };

        for (let sequence = 0; sequence < 10; sequence++) {
            const scope = { tenant_id: `t${sequence}`, account_id: "wallet" };
            await runCommand(database.path, { op: "init", ...scope, credits: 100 });
            await runCommand(database.path, {
                op: "reserve",
                ...scope,
                request_id: "r1",
                idempotency_key: "k1",
                amount: 70,
            });

            // What a correct system answers: the first settlement counts, and a key keeps the usage it was first used with
            let settled: number | undefined;
            const bound = new Map<string, number>();
            for (let step = 0; step < 6; step++) {
                const key = pick<Key>([undefined, null, "s1", "s2", "s3"]);
                const usage = pick([10, 30]);
                const keptUsage = typeof key === "string" ? bound.get(key) : undefined;
                const accepted =
                    keptUsage === undefined ? settled === undefined || settled === usage : keptUsage === usage;
                if (accepted) {
                    settled ??= usage;
                    if (typeof key === "string") {
                        bound.set(key, usage);
                    }
                }

                const answer = await runCommand(database.path, {
                    op: "settle",
                    ...scope,
                    request_id: "r1",
                    actual_usage: usage,
                    ...(key === undefined ? {} : { idempotency_key: key }),
                });

                assert.deepEqual(
                    { sequence, step, answer: answerOf(answer), credits: answer.output.credits },
                    {
                        sequence,
                        step,
                        answer: accepted ? "0 reserved, credits " + (100 - (settled as number)) : "2 CONFLICT",
                        credits: accepted ? 100 - (settled as number) : undefined,
                    }
                );
            }
            assert.deepEqual(
                (await runCommand(database.path, { op: "balance", ...scope })).output,
                balanceOf(100 - (settled as number), 0, settled as number)
            );
        }
    });

    it("keeps the funds of other open reservations when the same settlement is sent twice", async () => {
        await reserve("r2", "k2", 20);

        await settle(70, "s1");
        await settle(70, "s1");

        assert.deepEqual(
            {
                balance: await balance(),
                openReservations: rowsOf(
                    database.path,
                    "SELECT sum(amount) AS total FROM reservations WHERE state = 'reserved'"
                ),
            },
            { balance: balanceOf(10, 20, 70), openReservations: [{ total: 20 }] }
        );
    });

    it("answers a retry after the response was lost, with the same, a new or no key", async () => {
        const lost = await settle(30, "s1", "r1", { ASSESSMENT_FAIL_AT: "after-result-before-response" });

        const answers = [await settle(30, "s1"), await settle(30, "s2"), await settle(30)];

        assert.deepEqual(
            { lost: lost.exitStatus, answers: answers.map(({ output }) => output), balance: await balance() },
            { lost: 86, answers: Array(3).fill(SETTLED_30), balance: balanceOf(70, 0, 30) }
        );
    });

    it("exits with the lost-response status for a replay too, and changes nothing", async () => {
        await settle(30, "s1");
        const before = dumpOf(database.path);

        const replayed = await settle(30, "s1", "r1", { ASSESSMENT_FAIL_AT: "after-result-before-response" });

        assert.deepEqual({ status: replayed.exitStatus, data: dumpOf(database.path) }, { status: 86, data: before });
    });

    it("does not let the key of a reservation be used for a settlement", async () => {
        const before = dumpOf(database.path);

        const reused = await settle(30, "k1");

        assert.deepEqual(
            { answer: answerOf(reused), data: dumpOf(database.path) },
            { answer: "2 CONFLICT", data: before }
        );
    });

    it("claims no key when the usage is more than the reservation", async () => {
        const tooMuch = await settle(100, "s1");
        const proper = await settle(30, "s1");

        assert.deepEqual(
            { tooMuch: answerOf(tooMuch), proper: proper.output, balance: await balance() },
            { tooMuch: "2 INVALID_INPUT", proper: SETTLED_30, balance: balanceOf(70, 0, 30) }
        );
    });

    it("claims no key when the reservation does not exist", async () => {
        const missing = await settle(30, "s1", "nobody");
        const proper = await settle(30, "s1");

        assert.deepEqual(
            { missing: answerOf(missing), proper: proper.output },
            { missing: "0 NOT_FOUND", proper: SETTLED_30 }
        );
    });

    it("waits for ASSESSMENT_DELAY_MS before it changes anything", async () => {
        const started = Date.now();

        await settle(30, "s1", "r1", { ASSESSMENT_DELAY_MS: "600" });

        assert.ok(Date.now() - started >= 600, "the settlement did not wait");
    });

    it("explains a conflict with a fixed text that holds nothing of the command", async () => {
        await settle(30, "secret-key");

        const conflict = await settle(10, "secret-key");

        assert.equal(conflict.output.code, "CONFLICT");
        assert.doesNotMatch(String(conflict.output.detail), /secret|10|30/);
    });
});

describe("settlement of reservations made by the old command line", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    const settle = (scope: object, requestId: string, usage: number, key?: Key): Promise<CommandResult> =>
        runCommand(database.path, {
            op: "settle",
            ...scope,
            request_id: requestId,
            actual_usage: usage,
            ...(key === undefined ? {} : { idempotency_key: key }),
        });

    it("settles the old reservation once and answers every retry with that settlement", async () => {
        const answers = [
            await settle(LEGACY_A, "legacy-job", 25, "x1"),
            await settle(LEGACY_A, "legacy-job", 25, "x1"),
            await settle(LEGACY_A, "legacy-job", 25, "x2"),
            await settle(LEGACY_A, "legacy-job", 25),
        ];
        const changed = await settle(LEGACY_A, "legacy-job", 30, "x3");

        assert.deepEqual(
            {
                answers: answers.map(({ output }) => output),
                changed: answerOf(changed),
                balance: (await runCommand(database.path, { op: "balance", ...LEGACY_A })).output,
                other: (await runCommand(database.path, { op: "balance", ...LEGACY_B })).output,
            },
            {
                answers: Array(4).fill({ ok: true, credits: 75 }),
                changed: "2 CONFLICT",
                balance: balanceOf(75, 0, 25),
                other: balanceOf(100),
            }
        );
    });

    it("cannot say what an old settled reservation was settled with, so it answers neither way", async () => {
        // Settled before the usage was recorded: the old command line never kept it
        tamper(
            database.path,
            `INSERT INTO reservations VALUES('old-settled','legacy-b','wallet',30,'settled');
            UPDATE accounts SET available=70, spent=30 WHERE tenant='legacy-b'`
        );
        const hashBefore = hashOf(database.path);

        const answers = [
            await settle(LEGACY_B, "old-settled", 30, "x1"),
            await settle(LEGACY_B, "old-settled", 10),
            await settle(LEGACY_B, "old-settled", 0, null),
        ].map(answerOf);

        assert.deepEqual(
            { answers, unchanged: hashOf(database.path) === hashBefore, version: versionOf(database.path) },
            { answers: Array(3).fill("2 UNVERIFIABLE"), unchanged: true, version: 1 }
        );
    });
});
