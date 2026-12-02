import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createTestDatabase, runCommand, type TestDatabase } from "../../infra/test/test-database.ts";

const ACCOUNT = { tenant_id: "a", account_id: "wallet" };
// Long enough for both processes to read the balance before either of them changes it
const OVERLAP_DELAY_MS = "500";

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
                answers: results.map(({ exitStatus, output }) => `${exitStatus} ${output.code ?? "reserved"}`).sort(),
                balance: balance.output,
            },
            {
                answers: ["0 INSUFFICIENT", "0 reserved"],
                balance: { ok: true, credits: 30, available: 30, reserved: 70, spent: 0 },
            }
        );
    });
});
