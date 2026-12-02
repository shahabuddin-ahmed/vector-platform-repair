import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CommandController } from "../command.ts";
import { BadRequestException, RejectedException } from "../../exception/command-exception.ts";
import type { CreditService } from "../../service/credit.ts";

// Checking a command never reaches the service
const controller = new CommandController({} as CreditService);

const ACCOUNT = { tenant_id: "a", account_id: "wallet" };
const init = (changes: object = {}) => ({ op: "init", ...ACCOUNT, credits: 100, ...changes });
const balance = (changes: object = {}) => ({ op: "balance", ...ACCOUNT, ...changes });
const reserve = (changes: object = {}) => ({
    op: "reserve",
    ...ACCOUNT,
    request_id: "r1",
    idempotency_key: "k1",
    amount: 70,
    ...changes,
});
const settle = (changes: object = {}) => ({
    op: "settle",
    ...ACCOUNT,
    request_id: "r1",
    idempotency_key: "s1",
    actual_usage: 30,
    ...changes,
});

const TOO_BIG = Number.MAX_SAFE_INTEGER + 1;
// A string with half of a character cannot be stored as text
const BROKEN_TEXT = "\ud800";

// [field the answer names, command]. A field set to undefined is missing from the command.
const INVALID: [string, object][] = [
    ["command", null as unknown as object],
    ["tenant_id", init({ tenant_id: undefined })],
    ["tenant_id", init({ tenant_id: "" })],
    ["tenant_id", init({ tenant_id: 1 })],
    ["tenant_id", init({ tenant_id: null })],
    ["tenant_id", init({ tenant_id: BROKEN_TEXT })],
    ["account_id", init({ account_id: undefined })],
    ["account_id", init({ account_id: "" })],
    ["credits", init({ credits: undefined })],
    ["credits", init({ credits: 0 })],
    ["credits", init({ credits: -5 })],
    ["credits", init({ credits: 10.5 })],
    ["credits", init({ credits: "lots" })],
    ["credits", init({ credits: "100" })],
    ["credits", init({ credits: null })],
    ["credits", init({ credits: true })],
    ["credits", init({ credits: TOO_BIG })],
    ["credits", init({ credits: 1e300 })],
    ["tenant_id", balance({ tenant_id: undefined })],
    ["account_id", balance({ account_id: 7 })],
    ["request_id", reserve({ request_id: undefined })],
    ["request_id", reserve({ request_id: "" })],
    ["request_id", reserve({ request_id: 5 })],
    ["idempotency_key", reserve({ idempotency_key: undefined })],
    ["idempotency_key", reserve({ idempotency_key: null })],
    ["idempotency_key", reserve({ idempotency_key: "" })],
    ["idempotency_key", reserve({ idempotency_key: 7 })],
    ["amount", reserve({ amount: undefined })],
    ["amount", reserve({ amount: -50 })],
    ["amount", reserve({ amount: 0 })],
    ["amount", reserve({ amount: 0.5 })],
    ["amount", reserve({ amount: "70" })],
    ["amount", reserve({ amount: TOO_BIG })],
    ["request_id", settle({ request_id: undefined })],
    ["actual_usage", settle({ actual_usage: undefined })],
    ["actual_usage", settle({ actual_usage: -50 })],
    ["actual_usage", settle({ actual_usage: 0.5 })],
    ["actual_usage", settle({ actual_usage: "30" })],
    ["actual_usage", settle({ actual_usage: null })],
    ["actual_usage", settle({ actual_usage: TOO_BIG })],
    ["idempotency_key", settle({ idempotency_key: "" })],
    ["idempotency_key", settle({ idempotency_key: 5 })],
];

describe("checking a command", () => {
    for (const [field, command] of INVALID) {
        it(`rejects ${field} in ${JSON.stringify(command)}`, () => {
            assert.throws(
                () => controller.parse(command),
                (error) => {
                    assert.ok(error instanceof BadRequestException);
                    assert.equal(error.code, "INVALID_INPUT");
                    // The answer names the field, never the value
                    assert.ok(error.message.startsWith(`${field} `), error.message);
                    return true;
                }
            );
        });
    }

    for (const command of [{}, { op: "transfer" }, { op: 5 }, { op: "INIT" }, [], 7, "text", true]) {
        it(`answers UNKNOWN_OPERATION for ${JSON.stringify(command)}`, () => {
            assert.throws(
                () => controller.parse(command),
                (error) => {
                    assert.ok(error instanceof RejectedException);
                    assert.equal(error.code, "UNKNOWN_OPERATION");
                    assert.equal(error.exitStatus, 0);
                    return true;
                }
            );
        });
    }

    it("keeps only the fields the operation uses", () => {
        assert.deepEqual(controller.parse({ ...init(), extra: true, request_id: "r9" }), init());
        assert.deepEqual(controller.parse({ ...balance(), credits: 5 }), balance());
        assert.deepEqual(controller.parse({ ...reserve(), actual_usage: 3 }), reserve());
        assert.deepEqual(controller.parse({ ...settle(), amount: 3 }), settle());
    });

    it("accepts the smallest and largest values", () => {
        const largest = init({ credits: Number.MAX_SAFE_INTEGER });
        assert.deepEqual(controller.parse(largest), largest);
        assert.deepEqual(controller.parse(reserve({ amount: 1 })), reserve({ amount: 1 }));
        assert.deepEqual(controller.parse(settle({ actual_usage: 0 })), settle({ actual_usage: 0 }));
    });

    it("accepts a settlement without a key, or with a null key", () => {
        for (const idempotency_key of [undefined, null]) {
            const checked = controller.parse(settle({ idempotency_key }));
            assert.equal((checked as { idempotency_key?: string }).idempotency_key, undefined);
        }
    });
});
