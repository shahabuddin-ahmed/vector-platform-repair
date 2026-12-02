import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createTestDatabase, runCommand, type TestDatabase } from "../../infra/test/test-database.ts";

const ACCOUNT = { tenant_id: "a", account_id: "wallet" };
// Each process pauses after reading the balance. Both read it before either writes, unless one starts
// more than this late: far longer than a process takes to start, so the race happens every time.
const OVERLAP_DELAY_MS = "1000";

describe("competing reservations", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        const created = await runCommand(database.path, { op: "init", ...ACCOUNT, credits: 100 });
        assert.deepEqual(created.output, { ok: true, credits: 100 });
    });

    afterEach(() => database.remove());

    it("lets only one of two processes reserve 70 of 100 credits", async () => {
        const reserve = (requestId: string) =>
            runCommand(
                database.path,
                { op: "reserve", ...ACCOUNT, request_id: requestId, idempotency_key: `key-${requestId}`, amount: 70 },
                { ASSESSMENT_DELAY_MS: OVERLAP_DELAY_MS }
            );

        const results = await Promise.all([reserve("r1"), reserve("r2")]);
        const balance = await runCommand(database.path, { op: "balance", ...ACCOUNT });

        // One comparison, so a failure shows both answers and the balance they left behind
        assert.deepEqual(
            {
                answers: results
                    .map(({ exitStatus, output }) => {
                        const answer = output.ok === true ? `reserved, credits ${output.credits}` : output.code;
                        return `${exitStatus} ${answer ?? output.noResult}`;
                    })
                    .sort(),
                balance: balance.output,
            },
            {
                answers: ["0 INSUFFICIENT", "0 reserved, credits 30"],
                balance: { ok: true, credits: 30, available: 30, reserved: 70, spent: 0 },
            }
        );
    });
});
