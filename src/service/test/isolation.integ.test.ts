import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    answerOf,
    balanceOf,
    createTestDatabase,
    rowsOf,
    runCommand,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

const A = { tenant_id: "a", account_id: "wallet" };
const B = { tenant_id: "b", account_id: "wallet" };
const A_SECOND = { tenant_id: "a", account_id: "second" };

describe("tenants and accounts that use the same names", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        for (const scope of [A, B, A_SECOND]) {
            await runCommand(database.path, { op: "init", ...scope, credits: 100 });
        }
    });

    afterEach(() => database.remove());

    const reserve = (scope: object, requestId: string, key: string, amount: number) =>
        runCommand(database.path, { op: "reserve", ...scope, request_id: requestId, idempotency_key: key, amount });

    const settle = (scope: object, requestId: string, usage: number) =>
        runCommand(database.path, { op: "settle", ...scope, request_id: requestId, actual_usage: usage });

    const balance = async (scope: object) => (await runCommand(database.path, { op: "balance", ...scope })).output;

    it("keeps the same request ID and key apart in two tenants", async () => {
        const forA = await reserve(A, "r1", "k1", 10);
        const forB = await reserve(B, "r1", "k1", 20);

        assert.deepEqual(
            { forA: forA.output, forB: forB.output, a: await balance(A), b: await balance(B) },
            {
                forA: { ok: true, request_id: "r1", credits: 90 },
                forB: { ok: true, request_id: "r1", credits: 80 },
                a: balanceOf(90, 10),
                b: balanceOf(80, 20),
            }
        );
    });

    it("keeps the same request ID and key apart in two accounts of one tenant", async () => {
        await reserve(A, "r1", "k1", 10);
        const second = await reserve(A_SECOND, "r1", "k1", 30);

        assert.deepEqual(
            { second: second.output, a: await balance(A), aSecond: await balance(A_SECOND) },
            { second: { ok: true, request_id: "r1", credits: 70 }, a: balanceOf(90, 10), aSecond: balanceOf(70, 30) }
        );
    });

    it("never answers a tenant with the stored result of another", async () => {
        await reserve(A, "a-job", "shared-key", 10);

        // Tenant b has too little for this: it must be told so, not handed a's success
        const forB = await reserve(B, "b-job", "shared-key", 500);

        assert.deepEqual(
            { answer: answerOf(forB), b: await balance(B) },
            { answer: "0 INSUFFICIENT", b: balanceOf(100) }
        );
    });

    it("does not let a tenant settle the reservation of another", async () => {
        await reserve(A, "a-job", "k1", 70);

        const settled = await settle(B, "a-job", 30);

        assert.deepEqual(
            { answer: answerOf(settled), a: await balance(A), b: await balance(B) },
            { answer: "0 NOT_FOUND", a: balanceOf(30, 70), b: balanceOf(100) }
        );
    });

    it("does not let an account settle the reservation of another account of the same tenant", async () => {
        await reserve(A, "a-job", "k1", 70);

        const settled = await settle(A_SECOND, "a-job", 30);

        assert.deepEqual(
            { answer: answerOf(settled), a: await balance(A), aSecond: await balance(A_SECOND) },
            { answer: "0 NOT_FOUND", a: balanceOf(30, 70), aSecond: balanceOf(100) }
        );
    });

    it("does not close a reservation when the settling scope has no account", async () => {
        await reserve(A, "a-job", "k1", 70);

        const settled = await settle({ tenant_id: "nobody", account_id: "x" }, "a-job", 30);

        assert.deepEqual(
            {
                answer: answerOf(settled),
                state: rowsOf(database.path, "SELECT state FROM reservations WHERE request_id = 'a-job'"),
                a: await balance(A),
            },
            { answer: "0 NOT_FOUND", state: [{ state: "reserved" }], a: balanceOf(30, 70) }
        );
    });

    it("settles each tenant's own reservation when both use the same request ID", async () => {
        await reserve(A, "r1", "ka", 10);
        await reserve(B, "r1", "kb", 20);

        const forB = await settle(B, "r1", 5);

        assert.deepEqual(
            { forB: forB.output, a: await balance(A), b: await balance(B) },
            { forB: { ok: true, credits: 95 }, a: balanceOf(90, 10), b: balanceOf(95, 0, 5) }
        );
    });

    it("leaves the wallet unchanged when a request ID is used again in the same scope with other data", async () => {
        await reserve(A, "r1", "k1", 10);

        const again = await reserve(A, "r1", "k2", 50);

        assert.deepEqual(
            {
                exitStatus: again.exitStatus,
                a: await balance(A),
                reservations: rowsOf(database.path, "SELECT count(*) AS n FROM reservations"),
            },
            { exitStatus: 2, a: balanceOf(90, 10), reservations: [{ n: 1 }] }
        );
    });
});
