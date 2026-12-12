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
    tamperPastFence,
    TEST_ACCOUNT,
    versionOf,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

const LEGACY_A = { tenant_id: "legacy-a", account_id: "wallet" };
const LEGACY_B = { tenant_id: "legacy-b", account_id: "wallet" };

describe("reserve with an idempotency key", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
    });

    afterEach(() => database.remove());

    const reserve = (requestId: string, key: string, amount: number, settings: Record<string, string> = {}) =>
        runCommand(
            database.path,
            { op: "reserve", ...TEST_ACCOUNT, request_id: requestId, idempotency_key: key, amount },
            settings
        );

    const settle = (requestId: string, usage: number, key?: string) =>
        runCommand(database.path, {
            op: "settle",
            ...TEST_ACCOUNT,
            request_id: requestId,
            actual_usage: usage,
            ...(key === undefined ? {} : { idempotency_key: key }),
        });

    const balance = async () => (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output;

    it("answers the same command again with the stored result and charges once", async () => {
        const first = await reserve("r1", "k1", 40);
        const again = await reserve("r1", "k1", 40);

        assert.deepEqual(
            { first: first.output, again: again, balance: await balance() },
            {
                first: { ok: true, request_id: "r1", credits: 60 },
                again: { exitStatus: 0, output: { ok: true, request_id: "r1", credits: 60 } },
                balance: balanceOf(60, 40),
            }
        );
    });

    it("treats the same command with its fields in another order as the same command", async () => {
        const first = await reserve("r1", "k1", 40);
        const reordered = await runCommand(
            database.path,
            '{"amount":40,"idempotency_key":"k1","request_id":"r1","account_id":"wallet","tenant_id":"a","op":"reserve"}'
        );

        assert.deepEqual(
            { reordered: reordered.output, balance: await balance() },
            { reordered: first.output, balance: balanceOf(60, 40) }
        );
    });

    it("rejects a key that comes back with another amount, and changes nothing", async () => {
        await reserve("r1", "k1", 40);
        const before = dumpOf(database.path);

        const changed = await reserve("r1", "k1", 50);

        assert.deepEqual(
            { answer: answerOf(changed), data: dumpOf(database.path) },
            { answer: "2 CONFLICT", data: before }
        );
    });

    it("rejects a key that comes back with another request ID, and changes nothing", async () => {
        await reserve("r1", "k1", 40);
        const before = dumpOf(database.path);

        const changed = await reserve("r2", "k1", 40);

        assert.deepEqual(
            { answer: answerOf(changed), data: dumpOf(database.path) },
            { answer: "2 CONFLICT", data: before }
        );
    });

    it("rejects a request ID that comes back with another amount under a new key, and claims no key", async () => {
        await reserve("r1", "k1", 40);
        const before = dumpOf(database.path);

        const changed = await reserve("r1", "k2", 50);
        const afterwards = {
            answer: answerOf(changed),
            data: dumpOf(database.path),
        };
        // The key of the rejected command was never claimed, so it is free for a real reservation
        const reused = await reserve("r2", "k2", 10);

        assert.deepEqual(
            { afterwards, reused: reused.output },
            { afterwards: { answer: "2 CONFLICT", data: before }, reused: { ok: true, request_id: "r2", credits: 50 } }
        );
    });

    it("answers the same request ID and amount under a new key with the original result, without a second debit", async () => {
        const first = await reserve("r1", "k1", 40);

        const again = await reserve("r1", "k2", 40);
        const keyReplay = await reserve("r1", "k2", 40);

        assert.deepEqual(
            {
                again: again.output,
                keyReplay: keyReplay.output,
                balance: await balance(),
                results: rowsOf(database.path, "SELECT op_key, request_id, payload FROM results ORDER BY rowid"),
            },
            {
                again: first.output,
                keyReplay: first.output,
                balance: balanceOf(60, 40),
                results: [
                    { op_key: "k1", request_id: "r1", payload: '["reserve","r1",40]' },
                    { op_key: "k2", request_id: "r1", payload: '["reserve","r1",40]' },
                ],
            }
        );
    });

    it("keeps answering with the result of the time, after the account has moved on", async () => {
        const first = await reserve("r1", "k1", 40);
        await settle("r1", 10);

        const sameKey = await reserve("r1", "k1", 40);
        const newKey = await reserve("r1", "k2", 40);

        assert.deepEqual(
            { sameKey: sameKey.output, newKey: newKey.output, balance: await balance() },
            { sameKey: first.output, newKey: first.output, balance: balanceOf(90, 0, 10) }
        );
    });

    it("does not let a key that holds a settlement be used for a reservation", async () => {
        await reserve("r1", "k1", 40);
        await settle("r1", 10, "s1");
        const before = dumpOf(database.path);

        const reused = await reserve("r2", "s1", 10);

        assert.deepEqual(
            { answer: answerOf(reused), data: dumpOf(database.path) },
            { answer: "2 CONFLICT", data: before }
        );
    });

    it("names the rule in a conflict and nothing from the command", async () => {
        await reserve("secret-request", "secret-key", 40);

        const conflict = await reserve("secret-request", "secret-key", 41);

        assert.equal(conflict.output.code, "CONFLICT");
        assert.equal(typeof conflict.output.detail, "string");
        assert.doesNotMatch(String(conflict.output.detail), /secret|40|41/);
    });

    it("replays after a response was lost, without a second effect", async () => {
        const lost = await reserve("r1", "k1", 40, { ASSESSMENT_FAIL_AT: "after-result-before-response" });
        const retried = await reserve("r1", "k1", 40);
        const again = await reserve("r1", "k1", 40);

        assert.deepEqual(
            { lost: lost.exitStatus, retried: retried.output, again: again.output, balance: await balance() },
            {
                lost: 86,
                retried: { ok: true, request_id: "r1", credits: 60 },
                again: { ok: true, request_id: "r1", credits: 60 },
                balance: balanceOf(60, 40),
            }
        );
    });

    it("exits with the lost-response status for a replay too, and changes nothing", async () => {
        await reserve("r1", "k1", 40);
        const before = dumpOf(database.path);

        const replayed = await reserve("r1", "k1", 40, { ASSESSMENT_FAIL_AT: "after-result-before-response" });

        assert.deepEqual({ status: replayed.exitStatus, data: dumpOf(database.path) }, { status: 86, data: before });
    });
});

describe("init of an account that already exists", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createTestDatabase();
    });

    afterEach(() => database.remove());

    const init = (credits: number, scope: object = TEST_ACCOUNT) =>
        runCommand(database.path, { op: "init", ...scope, credits });

    it("answers the same grant with the current balance and does not reset anything", async () => {
        await init(100);
        await runCommand(database.path, {
            op: "reserve",
            ...TEST_ACCOUNT,
            request_id: "r1",
            idempotency_key: "k1",
            amount: 40,
        });

        const again = await init(100);

        assert.deepEqual(
            { again: again.output, data: rowsOf(database.path, "SELECT available, reserved, granted FROM accounts") },
            { again: { ok: true, credits: 60 }, data: [{ available: 60, reserved: 40, granted: 100 }] }
        );
    });

    it("rejects another grant and changes nothing", async () => {
        await init(100);
        const before = dumpOf(database.path);

        const conflicting = await init(500);

        assert.deepEqual(
            { answer: answerOf(conflicting), data: dumpOf(database.path) },
            { answer: "2 CONFLICT", data: before }
        );
    });

    it("lets only one of two different grants through when they arrive together", async () => {
        const results = await Promise.all([init(100), init(500)]);

        const accepted = results.filter(({ output }) => output.ok === true);
        assert.deepEqual(
            {
                answers: results.map(({ exitStatus, output }) => `${exitStatus} ${output.code ?? "ok"}`).sort(),
                balance: (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output,
            },
            {
                answers: ["0 ok", "2 CONFLICT"],
                balance: balanceOf(accepted[0]?.output.credits as number),
            }
        );
    });

    it("compares an upgraded legacy account with the grant its balances add up to", async () => {
        const legacy = createLegacyCopy();
        try {
            const hashBefore = hashOf(legacy.path);

            const conflicting = await runCommand(legacy.path, { op: "init", ...LEGACY_A, credits: 500 });
            const unchanged = hashOf(legacy.path) === hashBefore && versionOf(legacy.path) === 1;
            const same = await runCommand(legacy.path, { op: "init", ...LEGACY_A, credits: 100 });

            assert.deepEqual(
                { conflicting: answerOf(conflicting), unchanged, same: same.output, version: versionOf(legacy.path) },
                { conflicting: "2 CONFLICT", unchanged: true, same: { ok: true, credits: 60 }, version: 2 }
            );
        } finally {
            legacy.remove();
        }
    });
});

describe("results stored by the old command line", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    // Any accepted command upgrades the database
    const upgrade = () => runCommand(database.path, { op: "init", tenant_id: "new", account_id: "wallet", credits: 5 });

    const reserve = (scope: object, requestId: string, key: string, amount: number) =>
        runCommand(database.path, {
            op: "reserve",
            ...scope,
            request_id: requestId,
            idempotency_key: key,
            amount,
        });

    const LEGACY_REPLAY = { ok: true, request_id: "legacy-job", credits: 60, legacy_unverified: true };

    it("replays an old result for the request it belongs to, marked as unverified", async () => {
        const replayed = await reserve(LEGACY_A, "legacy-job", "legacy-reserve-key", 40);

        assert.deepEqual(
            {
                replayed: replayed,
                version: versionOf(database.path),
                balance: (await runCommand(database.path, { op: "balance", ...LEGACY_A })).output,
                results: rowsOf(database.path, "SELECT op_key, payload FROM results"),
            },
            {
                replayed: { exitStatus: 0, output: LEGACY_REPLAY },
                version: 2,
                balance: balanceOf(60, 40),
                results: [{ op_key: "legacy-reserve-key", payload: null }],
            }
        );
    });

    it("replays only the fields a reserve answers, whatever else the stored text holds", async () => {
        await upgrade();
        tamperPastFence(
            database.path,
            `UPDATE results SET result_json='{"ok":true,"request_id":"legacy-job","credits":60,"admin":true,"legacy_unverified":false}'
            WHERE op_key='legacy-reserve-key'`
        );

        const byKey = await reserve(LEGACY_A, "legacy-job", "legacy-reserve-key", 40);
        const byNewKey = await reserve(LEGACY_A, "legacy-job", "another-key", 40);

        assert.deepEqual([byKey.output, byNewKey.output], [LEGACY_REPLAY, LEGACY_REPLAY]);
    });

    it("rejects an old key that comes back with another amount or request ID, and leaves the file as it was", async () => {
        const hashBefore = hashOf(database.path);

        const answers = [
            await reserve(LEGACY_A, "legacy-job", "legacy-reserve-key", 999),
            await reserve(LEGACY_A, "other-job", "legacy-reserve-key", 40),
        ].map(answerOf);

        assert.deepEqual(
            { answers, unchanged: hashOf(database.path) === hashBefore, version: versionOf(database.path) },
            { answers: ["2 CONFLICT", "2 CONFLICT"], unchanged: true, version: 1 }
        );
    });

    it("never hands the old result to another tenant that sends the same key", async () => {
        const foreign = await reserve(LEGACY_B, "b-job", "legacy-reserve-key", 10);

        assert.deepEqual(foreign.output, { ok: true, request_id: "b-job", credits: 90 });
    });

    it("answers the same request under a new key with the old result, and binds the new key beside it", async () => {
        const first = await reserve(LEGACY_A, "legacy-job", "new-key", 40);
        const second = await reserve(LEGACY_A, "legacy-job", "new-key", 40);

        assert.deepEqual(
            {
                first: first.output,
                second: second.output,
                balance: (await runCommand(database.path, { op: "balance", ...LEGACY_A })).output,
                results: rowsOf(database.path, "SELECT op_key, payload, result_json FROM results ORDER BY rowid").map(
                    ({ op_key, payload, result_json }) => ({
                        op_key,
                        payload,
                        result: JSON.parse(String(result_json)),
                    })
                ),
            },
            {
                first: LEGACY_REPLAY,
                second: LEGACY_REPLAY,
                balance: balanceOf(60, 40),
                results: [
                    {
                        op_key: "legacy-reserve-key",
                        payload: null,
                        result: { ok: true, request_id: "legacy-job", credits: 60 },
                    },
                    { op_key: "new-key", payload: '["reserve","legacy-job",40]', result: LEGACY_REPLAY },
                ],
            }
        );
    });

    it("rejects the same request under a new key with another amount, and leaves the file as it was", async () => {
        const hashBefore = hashOf(database.path);

        const changed = await reserve(LEGACY_A, "legacy-job", "new-key", 41);

        assert.deepEqual(
            { answer: answerOf(changed), unchanged: hashOf(database.path) === hashBefore },
            { answer: "2 CONFLICT", unchanged: true }
        );
    });

    describe("with no key, a second result or no result at all", () => {
        // A result the old command line wrote for "idempotency_key": null, for a reservation it made
        const NULL_KEY = `INSERT INTO reservations VALUES('nk','legacy-b','wallet',10,'reserved');
            UPDATE accounts SET available=90, reserved=10 WHERE tenant='legacy-b';
            INSERT INTO results VALUES(NULL,'{"ok":true,"request_id":"nk","credits":90}');`;

        it("finds a result with no key by its request ID, and never by a key", async () => {
            tamper(database.path, NULL_KEY);

            const replayed = await reserve(LEGACY_B, "nk", "nk-key", 10);
            const fresh = await reserve(LEGACY_B, "fresh", "fresh-key", 5);

            assert.deepEqual(
                {
                    replayed: replayed.output,
                    fresh: fresh.output,
                    results: rowsOf(
                        database.path,
                        "SELECT op_key, request_id, payload FROM results WHERE tenant='legacy-b' ORDER BY rowid"
                    ),
                },
                {
                    replayed: { ok: true, request_id: "nk", credits: 90, legacy_unverified: true },
                    fresh: { ok: true, request_id: "fresh", credits: 85 },
                    results: [
                        { op_key: null, request_id: "nk", payload: null },
                        { op_key: "nk-key", request_id: "nk", payload: '["reserve","nk",10]' },
                        { op_key: "fresh-key", request_id: "fresh", payload: '["reserve","fresh",5]' },
                    ],
                }
            );
        });

        it("cannot say which of two old results was the original", async () => {
            tamper(
                database.path,
                `INSERT INTO results VALUES(NULL,'{"ok":true,"request_id":"legacy-job","credits":60}')`
            );
            const hashBefore = hashOf(database.path);

            const answer = await reserve(LEGACY_A, "legacy-job", "new-key", 40);

            assert.deepEqual(
                { answer: answerOf(answer), unchanged: hashOf(database.path) === hashBefore },
                { answer: "2 UNVERIFIABLE", unchanged: true }
            );
        });

        it("cannot verify a reservation that has no stored result", async () => {
            tamper(
                database.path,
                `INSERT INTO reservations VALUES('no-result','legacy-b','wallet',10,'reserved');
                UPDATE accounts SET available=90, reserved=10 WHERE tenant='legacy-b'`
            );
            const hashBefore = hashOf(database.path);

            const answers = [
                await reserve(LEGACY_B, "no-result", "k", 10),
                await reserve(LEGACY_B, "no-result", "k", 11),
            ].map(answerOf);

            assert.deepEqual(
                { answers, unchanged: hashOf(database.path) === hashBefore },
                { answers: ["2 UNVERIFIABLE", "2 CONFLICT"], unchanged: true }
            );
        });
    });

    describe("whose text cannot be trusted", () => {
        // The text of the stored result is read again at replay, so it is damaged after the upgrade here
        const damaged: [string, string][] = [
            ["a negative balance", '{"ok":true,"request_id":"legacy-job","credits":-5}'],
            ["a fractional balance", '{"ok":true,"request_id":"legacy-job","credits":60.5}'],
            ["a balance that is text", '{"ok":true,"request_id":"legacy-job","credits":"60"}'],
            [
                "a balance above the largest safe number",
                '{"ok":true,"request_id":"legacy-job","credits":9007199254740992}',
            ],
            ["no balance", '{"ok":true,"request_id":"legacy-job"}'],
            ["a failure", '{"ok":false,"request_id":"legacy-job","credits":60}'],
            ["a body that is not an answer to a reservation", '{"ok":true,"credits":60}'],
            ["another request ID", '{"ok":true,"request_id":"someone-else","credits":60}'],
            ["text that is not JSON", "not json"],
            ["a list", "[1]"],
            ["null", "null"],
        ];

        for (const [problem, text] of damaged) {
            it(`does not replay a result with ${problem}`, async () => {
                await upgrade();
                tamperPastFence(
                    database.path,
                    `UPDATE results SET result_json='${text}' WHERE op_key='legacy-reserve-key'`
                );
                const before = dumpOf(database.path);

                const byKey = await reserve(LEGACY_A, "legacy-job", "legacy-reserve-key", 40);
                const byRequest = await reserve(LEGACY_A, "legacy-job", "another-key", 40);

                assert.deepEqual(
                    { answers: [byKey, byRequest].map(answerOf), data: dumpOf(database.path) },
                    { answers: ["2 UNVERIFIABLE", "2 UNVERIFIABLE"], data: before }
                );
            });
        }
    });
});
