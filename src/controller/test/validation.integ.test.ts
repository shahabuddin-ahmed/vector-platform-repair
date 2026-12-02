import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    balanceOf,
    createLegacyCopy,
    createTestDatabase,
    hashOf,
    runCommand,
    TEST_ACCOUNT,
    type TestDatabase,
} from "../../infra/test/test-database.ts";

const LEGACY_ACCOUNT = { tenant_id: "legacy-a", account_id: "wallet" };

describe("rejected commands on a database that already holds data", () => {
    let database: TestDatabase;
    let hashBefore: string;

    beforeEach(() => {
        database = createLegacyCopy();
        hashBefore = hashOf(database.path);
    });

    afterEach(() => database.remove());

    const invalid: [string, unknown][] = [
        ["init with a negative grant", { op: "init", ...LEGACY_ACCOUNT, credits: -5 }],
        ["init with a text grant", { op: "init", ...LEGACY_ACCOUNT, credits: "lots" }],
        ["reserve of zero", { op: "reserve", ...LEGACY_ACCOUNT, request_id: "r1", idempotency_key: "k1", amount: 0 }],
        [
            "reserve with a fraction",
            { op: "reserve", ...LEGACY_ACCOUNT, request_id: "r1", idempotency_key: "k", amount: 0.5 },
        ],
        [
            "reserve with a null key",
            { op: "reserve", ...LEGACY_ACCOUNT, request_id: "r1", idempotency_key: null, amount: 5 },
        ],
        ["settle without usage", { op: "settle", ...LEGACY_ACCOUNT, request_id: "legacy-job" }],
        [
            "settle with negative usage",
            { op: "settle", ...LEGACY_ACCOUNT, request_id: "legacy-job", actual_usage: -50 },
        ],
        [
            "settle with more usage than reserved",
            { op: "settle", ...LEGACY_ACCOUNT, request_id: "legacy-job", actual_usage: 41 },
        ],
        ["a command that is null", null],
    ];

    for (const [name, command] of invalid) {
        it(`answers INVALID_INPUT and leaves the file as it was: ${name}`, async () => {
            const { exitStatus, output } = await runCommand(database.path, command);

            assert.deepEqual(
                { exitStatus, ok: output.ok, code: output.code, hasDetail: typeof output.detail === "string" },
                { exitStatus: 2, ok: false, code: "INVALID_INPUT", hasDetail: true }
            );
            assert.equal(hashOf(database.path), hashBefore);
        });
    }

    const refused: [string, unknown, string][] = [
        ["an account that does not exist", { op: "balance", tenant_id: "nobody", account_id: "wallet" }, "NOT_FOUND"],
        [
            "more than is available",
            { op: "reserve", ...LEGACY_ACCOUNT, request_id: "r1", idempotency_key: "k1", amount: 500 },
            "INSUFFICIENT",
        ],
        [
            "a reservation that does not exist",
            { op: "settle", ...LEGACY_ACCOUNT, request_id: "nope", actual_usage: 1 },
            "NOT_FOUND",
        ],
        ["an operation that does not exist", { op: "transfer" }, "UNKNOWN_OPERATION"],
    ];

    for (const [name, command, code] of refused) {
        it(`answers ${code} with exit status 0 and leaves the file as it was: ${name}`, async () => {
            const { exitStatus, output } = await runCommand(database.path, command);

            assert.deepEqual({ exitStatus, ok: output.ok, code: output.code }, { exitStatus: 0, ok: false, code });
            assert.equal(hashOf(database.path), hashBefore);
        });
    }
});

describe("commands that cannot be run", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createTestDatabase();
    });

    afterEach(() => database.remove());

    it("answers INVALID_INPUT with exit status 1 for text that is not JSON, without opening the database", async () => {
        const { exitStatus, output } = await runCommand(database.path, "{");

        assert.deepEqual(
            { exitStatus, ok: output.ok, code: output.code, file: existsSync(database.path) },
            { exitStatus: 1, ok: false, code: "INVALID_INPUT", file: false }
        );
    });

    it("does not create the database for an invalid command", async () => {
        const { exitStatus, output } = await runCommand(database.path, { op: "init", ...TEST_ACCOUNT });

        assert.deepEqual(
            { exitStatus, code: output.code, file: existsSync(database.path) },
            { exitStatus: 2, code: "INVALID_INPUT", file: false }
        );
    });

    it("does not create the database for an unknown operation", async () => {
        const { exitStatus, output } = await runCommand(database.path, { op: "transfer" });

        assert.deepEqual(
            { exitStatus, code: output.code, file: existsSync(database.path) },
            { exitStatus: 0, code: "UNKNOWN_OPERATION", file: false }
        );
    });

    it("answers ERROR with exit status 1 when the database cannot be opened", async () => {
        const { exitStatus, output } = await runCommand(join(database.path, "missing-folder", "x.sqlite"), {
            op: "balance",
            ...TEST_ACCOUNT,
        });

        assert.deepEqual(
            { exitStatus, ok: output.ok, code: output.code, hasDetail: typeof output.detail === "string" },
            { exitStatus: 1, ok: false, code: "ERROR", hasDetail: true }
        );
    });
});

describe("values at the edge of what is allowed", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        const created = await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
        assert.deepEqual(created.output, { ok: true, credits: 100 });
    });

    afterEach(() => database.remove());

    const reserve = (amount: number) =>
        runCommand(database.path, {
            op: "reserve",
            ...TEST_ACCOUNT,
            request_id: "r1",
            idempotency_key: "k1",
            amount,
        });

    const settle = (actualUsage: number, extra: object = {}) =>
        runCommand(database.path, {
            op: "settle",
            ...TEST_ACCOUNT,
            request_id: "r1",
            actual_usage: actualUsage,
            ...extra,
        });

    const balance = async () => (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output;

    it("reserves exactly what is available", async () => {
        const reserved = await reserve(100);

        assert.deepEqual(
            { exitStatus: reserved.exitStatus, output: reserved.output, balance: await balance() },
            { exitStatus: 0, output: { ok: true, request_id: "r1", credits: 0 }, balance: balanceOf(0, 100) }
        );
    });

    it("settles with no usage", async () => {
        await reserve(70);
        assert.deepEqual((await settle(0)).output, { ok: true, credits: 100 });
        assert.deepEqual(await balance(), balanceOf(100));
    });

    it("settles with the whole amount", async () => {
        await reserve(70);
        assert.deepEqual((await settle(70)).output, { ok: true, credits: 30 });
        assert.deepEqual(await balance(), balanceOf(30, 0, 70));
    });

    it("rejects more usage than was reserved, and the reservation can still be settled", async () => {
        await reserve(70);
        const refused = await settle(71);

        assert.deepEqual(
            { exitStatus: refused.exitStatus, code: refused.output.code, balance: await balance() },
            { exitStatus: 2, code: "INVALID_INPUT", balance: balanceOf(30, 70) }
        );

        assert.deepEqual((await settle(30)).output, { ok: true, credits: 70 });
        assert.deepEqual(await balance(), balanceOf(70, 0, 30));
    });

    it("settles without a key and with a null key", async () => {
        await reserve(70);
        const withNull = await settle(30, { idempotency_key: null });

        assert.deepEqual(
            { exitStatus: withNull.exitStatus, output: withNull.output },
            { exitStatus: 0, output: { ok: true, credits: 70 } }
        );
    });

    it("ignores fields the operation does not use", async () => {
        const created = await runCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100, extra: [1, 2] });

        assert.deepEqual(created.output, { ok: true, credits: 100 });
    });

    it("keeps the largest safe grant readable", async () => {
        const largest = { tenant_id: "big", account_id: "wallet" };
        const created = await runCommand(database.path, { op: "init", ...largest, credits: Number.MAX_SAFE_INTEGER });
        const read = await runCommand(database.path, { op: "balance", ...largest });

        assert.deepEqual(
            { created: created.output, read: read.output },
            {
                created: { ok: true, credits: Number.MAX_SAFE_INTEGER },
                read: balanceOf(Number.MAX_SAFE_INTEGER),
            }
        );
    });
});

describe("numbers the JSON parser would round", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    const A = '"tenant_id":"legacy-a","account_id":"wallet"';
    const texts: [string, string][] = [
        ["a grant", `{"op":"init",${A},"credits":100.00000000000000001}`],
        [
            "a reservation",
            `{"op":"reserve","tenant_id":"legacy-b","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":10.0000000000000001}`,
        ],
        ["a settlement", `{"op":"settle",${A},"request_id":"legacy-job","actual_usage":24.999999999999999999}`],
    ];

    for (const [what, text] of texts) {
        it(`rejects ${what} with a fraction the parser would round away, and leaves the file as it was`, async () => {
            const hashBefore = hashOf(database.path);

            const rejected = await runCommand(database.path, text);

            assert.deepEqual(
                {
                    exitStatus: rejected.exitStatus,
                    code: rejected.output.code,
                    unchanged: hashOf(database.path) === hashBefore,
                },
                { exitStatus: 2, code: "INVALID_INPUT", unchanged: true }
            );
        });
    }

    it("still accepts a whole number written with a decimal point or an exponent", async () => {
        const reserved = await runCommand(
            database.path,
            '{"op":"reserve","tenant_id":"legacy-b","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":1e1}'
        );
        const settled = await runCommand(
            database.path,
            `{"op":"settle","tenant_id":"legacy-a","account_id":"wallet","request_id":"legacy-job","actual_usage":25.0}`
        );

        assert.deepEqual(
            { reserved: reserved.output, settled: settled.output },
            { reserved: { ok: true, request_id: "r1", credits: 90 }, settled: { ok: true, credits: 75 } }
        );
    });
});
