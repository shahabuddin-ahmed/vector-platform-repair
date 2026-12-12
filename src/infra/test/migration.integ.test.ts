import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, it } from "node:test";
import { WRITER_FENCE_FUNCTION } from "../../constant/database.ts";
import {
    answerOf,
    balanceOf,
    createLegacyCopy,
    createTestDatabase,
    dumpOf,
    hashOf,
    rowsOf,
    runBaselineCommand,
    runCommand,
    tamper,
    TEST_ACCOUNT,
    versionOf,
    type TestDatabase,
} from "./test-database.ts";

const MAX = Number.MAX_SAFE_INTEGER;
const LEGACY_A = { tenant_id: "legacy-a", account_id: "wallet" };
const LEGACY_B = { tenant_id: "legacy-b", account_id: "wallet" };

// The legacy database holds: legacy-a/wallet 60 available, 40 reserved (reservation legacy-job, result
// legacy-reserve-key) and legacy-b/wallet 100 available. None of it was written by this program.
const reserveOnB = (path: string, settings: Record<string, string> = {}) =>
    runCommand(path, { op: "reserve", ...LEGACY_B, request_id: "r1", idempotency_key: "k1", amount: 10 }, settings);

// Any command that is accepted upgrades the database; this one changes nothing else
const initNewAccount = (path: string) =>
    runCommand(path, { op: "init", tenant_id: "new", account_id: "wallet", credits: 5 });

const ACCOUNTS =
    "SELECT tenant, account, available, reserved, spent, granted, grant_source FROM accounts ORDER BY 1, 2";

// SQL that adds one reservation of each amount to an account, for totals that SQLite cannot add in 64 bits
const reservationsOf = (tenant: string, state: string, amounts: number[]): string =>
    amounts
        .map((amount, n) => `INSERT INTO reservations VALUES('${tenant}-${n}','${tenant}','w',${amount},'${state}');`)
        .join("\n");

// More amounts of the largest safe number than a signed 64-bit total can hold (1,024 of them reach 2^63)
const MANY_LARGEST = Array(1100).fill(MAX);

describe("upgrading a copy of the legacy database", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    it("reads the old balances without changing the file", async () => {
        const hashBefore = hashOf(database.path);

        const answers = [
            (await runCommand(database.path, { op: "balance", ...LEGACY_A })).output,
            (await runCommand(database.path, { op: "balance", ...LEGACY_B })).output,
        ];

        assert.deepEqual(
            { answers, hashKept: hashOf(database.path) === hashBefore, version: versionOf(database.path) },
            { answers: [balanceOf(60, 40), balanceOf(100)], hashKept: true, version: 1 }
        );
    });

    it("upgrades on the first accepted command and keeps every old row", async () => {
        const resultBefore = rowsOf(database.path, "SELECT result_json FROM results")[0];

        const reserved = await reserveOnB(database.path);

        assert.deepEqual(
            { exitStatus: reserved.exitStatus, output: reserved.output, version: versionOf(database.path) },
            { exitStatus: 0, output: { ok: true, request_id: "r1", credits: 90 }, version: 2 }
        );
        assert.deepEqual(rowsOf(database.path, ACCOUNTS), [
            {
                tenant: "legacy-a",
                account: "wallet",
                available: 60,
                reserved: 40,
                spent: 0,
                granted: 100,
                grant_source: "derived_v1",
            },
            {
                tenant: "legacy-b",
                account: "wallet",
                available: 90,
                reserved: 10,
                spent: 0,
                granted: 100,
                grant_source: "derived_v1",
            },
        ]);
        assert.deepEqual(
            rowsOf(
                database.path,
                "SELECT request_id, tenant, account, amount, state, actual_usage FROM reservations ORDER BY 1"
            ),
            [
                {
                    request_id: "legacy-job",
                    tenant: "legacy-a",
                    account: "wallet",
                    amount: 40,
                    state: "reserved",
                    actual_usage: null,
                },
                {
                    request_id: "r1",
                    tenant: "legacy-b",
                    account: "wallet",
                    amount: 10,
                    state: "reserved",
                    actual_usage: null,
                },
            ]
        );
        // The old result keeps its text and its key, and now says whose it is. Its payload is unknown.
        assert.deepEqual(
            rowsOf(
                database.path,
                "SELECT tenant, account, op_key, request_id, payload, result_json FROM results WHERE op_key = 'legacy-reserve-key'"
            )[0],
            {
                tenant: "legacy-a",
                account: "wallet",
                op_key: "legacy-reserve-key",
                request_id: "legacy-job",
                payload: null,
                result_json: resultBefore?.result_json,
            }
        );
    });

    it("settles the legacy reservation after the upgrade", async () => {
        const settled = await runCommand(database.path, {
            op: "settle",
            ...LEGACY_A,
            request_id: "legacy-job",
            actual_usage: 25,
        });
        const balance = await runCommand(database.path, { op: "balance", ...LEGACY_A });

        assert.deepEqual(
            { settled: settled.output, balance: balance.output },
            { settled: { ok: true, credits: 75 }, balance: balanceOf(75, 0, 25) }
        );
        assert.deepEqual(rowsOf(database.path, "SELECT state, actual_usage FROM reservations"), [
            { state: "settled", actual_usage: 25 },
        ]);
    });

    it("leaves the three tables with foreign keys that name them, and nothing else", async () => {
        await initNewAccount(database.path);

        const names = rowsOf(
            database.path,
            "SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY 1, 2"
        );
        const keys = (table: string) =>
            rowsOf(
                database.path,
                `SELECT "table", "from", "to" FROM pragma_foreign_key_list('${table}') ORDER BY id, seq`
            );
        assert.deepEqual(
            {
                names: names.map(({ type, name }) => `${type}:${name}`),
                reservationKeys: keys("reservations"),
                resultKeys: keys("results"),
                brokenKeys: rowsOf(database.path, "PRAGMA foreign_key_check"),
                integrity: rowsOf(database.path, "PRAGMA integrity_check"),
            },
            {
                names: [
                    "table:accounts",
                    "table:reservations",
                    "table:results",
                    "trigger:accounts_delete_fence",
                    "trigger:accounts_insert_fence",
                    "trigger:accounts_writer_fence",
                    "trigger:reservations_delete_fence",
                    "trigger:reservations_insert_fence",
                    "trigger:reservations_writer_fence",
                    "trigger:results_delete_fence",
                    "trigger:results_insert_fence",
                    "trigger:results_writer_fence",
                ],
                reservationKeys: [
                    { table: "accounts", from: "tenant", to: "tenant" },
                    { table: "accounts", from: "account", to: "account" },
                ],
                resultKeys: [
                    { table: "reservations", from: "tenant", to: "tenant" },
                    { table: "reservations", from: "account", to: "account" },
                    { table: "reservations", from: "request_id", to: "request_id" },
                ],
                brokenKeys: [],
                integrity: [{ integrity_check: "ok" }],
            }
        );
    });

    it("migrates once when ten first commands arrive together", async () => {
        const results = await Promise.all(
            Array.from({ length: 10 }, (_, n) =>
                runCommand(database.path, { op: "init", tenant_id: `t${n}`, account_id: "wallet", credits: 5 })
            )
        );

        assert.deepEqual(
            {
                answers: results.map(({ exitStatus, output }) => ({ exitStatus, output })),
                version: versionOf(database.path),
                accounts: rowsOf(database.path, "SELECT count(*) AS n FROM accounts"),
                legacy: rowsOf(
                    database.path,
                    "SELECT tenant, available, reserved FROM accounts WHERE tenant LIKE 'legacy-%' ORDER BY 1"
                ),
                results: rowsOf(database.path, "SELECT op_key FROM results"),
            },
            {
                answers: Array(10).fill({ exitStatus: 0, output: { ok: true, credits: 5 } }),
                version: 2,
                accounts: [{ n: 12 }],
                legacy: [
                    { tenant: "legacy-a", available: 60, reserved: 40 },
                    { tenant: "legacy-b", available: 100, reserved: 0 },
                ],
                results: [{ op_key: "legacy-reserve-key" }],
            }
        );
    });

    it("keeps the upgrade when the response of the first command is lost, and answers the retry", async () => {
        const lost = await reserveOnB(database.path, { ASSESSMENT_FAIL_AT: "after-result-before-response" });
        const retried = await reserveOnB(database.path);

        assert.deepEqual(
            { lost: lost.exitStatus, version: versionOf(database.path), retried: answerOf(retried) },
            { lost: 86, version: 2, retried: "0 reserved, credits 90" }
        );
        assert.deepEqual(
            rowsOf(database.path, ACCOUNTS).map(({ available }) => available),
            [60, 90]
        );
    });

    it("undoes the whole upgrade when the first command fails after it", async () => {
        const hashBefore = hashOf(database.path);

        const failed = await reserveOnB(database.path, { ASSESSMENT_FAIL_AT: "after-account-update" });

        assert.deepEqual(
            {
                exitStatus: failed.exitStatus,
                code: failed.output.code,
                hashKept: hashOf(database.path) === hashBefore,
                version: versionOf(database.path),
            },
            { exitStatus: 2, code: "ERROR", hashKept: true, version: 1 }
        );
        assert.equal(answerOf(await reserveOnB(database.path)), "0 reserved, credits 90");
    });

    it("does not upgrade for a command that is refused", async () => {
        const hashBefore = hashOf(database.path);

        const tooMuch = await runCommand(database.path, {
            op: "reserve",
            ...LEGACY_B,
            request_id: "r1",
            idempotency_key: "k1",
            amount: 500,
        });
        const unknown = await runCommand(database.path, {
            op: "settle",
            ...LEGACY_B,
            request_id: "nope",
            actual_usage: 1,
        });

        assert.deepEqual(
            {
                answers: [tooMuch, unknown].map(answerOf),
                hashKept: hashOf(database.path) === hashBefore,
                version: versionOf(database.path),
            },
            { answers: ["0 INSUFFICIENT", "0 NOT_FOUND"], hashKept: true, version: 1 }
        );
    });
});

describe("a new database", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createTestDatabase();
    });

    afterEach(() => database.remove());

    it("starts at the new version", async () => {
        await runCommand(database.path, { op: "init", tenant_id: "a", account_id: "wallet", credits: 100 });

        assert.equal(versionOf(database.path), 2);
    });

    it("gets no tables from a command that only reads", async () => {
        const answer = await runCommand(database.path, { op: "balance", tenant_id: "a", account_id: "wallet" });

        assert.deepEqual(
            { answer: answerOf(answer), tables: rowsOf(database.path, "SELECT name FROM sqlite_schema") },
            { answer: "0 NOT_FOUND", tables: [] }
        );
    });
});

describe("legacy databases the upgrade must not touch", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    const BIG = `UPDATE accounts SET available=${MAX}, reserved=1 WHERE tenant='legacy-b';
        INSERT INTO reservations VALUES('big','legacy-b','wallet',1,'reserved')`;

    // [what is wrong, SQL that makes it so, words the answer must use]
    const damaged: [string, string, string][] = [
        ["a negative balance", "UPDATE accounts SET available=-5 WHERE tenant='legacy-b'", "balance"],
        ["a fractional balance", "UPDATE accounts SET available=10.5 WHERE tenant='legacy-b'", "balance"],
        ["a balance that is text", "UPDATE accounts SET available='lots' WHERE tenant='legacy-b'", "balance"],
        [
            "a balance that is text with a number in it",
            "UPDATE accounts SET available='100abc' WHERE tenant='legacy-b'",
            "balance",
        ],
        [
            "a balance that is hexadecimal text",
            "UPDATE accounts SET available='0x10' WHERE tenant='legacy-b'",
            "balance",
        ],
        ["a balance that is an empty text", "UPDATE accounts SET available='' WHERE tenant='legacy-b'", "balance"],
        [
            "a balance one above the largest safe number",
            `UPDATE accounts SET available=${MAX + 1} WHERE tenant='legacy-b'`,
            "balance",
        ],
        ["balances that add up to more than the largest safe number", BIG, "add up"],
        [
            "a reserved balance that differs from the open reservations",
            "UPDATE accounts SET reserved=41 WHERE tenant='legacy-a'",
            "reserved",
        ],
        ["more spent than the settled reservations", "UPDATE accounts SET spent=1 WHERE tenant='legacy-b'", "spent"],
        [
            "a reservation for an account that does not exist",
            "INSERT INTO reservations VALUES('orphan','nobody','x',5,'reserved')",
            "does not exist",
        ],
        ["a reservation in an unknown state", "UPDATE reservations SET state='cancelled'", "state"],
        ["a reservation with a fractional amount", "UPDATE reservations SET amount=40.5", "amount"],
        [
            "a result that belongs to no reservation",
            'INSERT INTO results VALUES(\'k\',\'{"ok":true,"request_id":"ghost","credits":1}\')',
            "result",
        ],
        ["a result that is not JSON", "INSERT INTO results VALUES('k','not json')", "result"],
        ["an index nobody knows", "CREATE INDEX extra ON accounts(spent)", "index or trigger"],
        [
            "a trigger nobody knows",
            "CREATE TRIGGER extra AFTER INSERT ON results BEGIN SELECT 1; END",
            "index or trigger",
        ],
        ["a column nobody knows", "ALTER TABLE accounts ADD COLUMN note TEXT", "columns"],
        // The original stores the number 5 as the text '5.0'. A result that says 5 for a reservation stored as '5'
        // was not made by it, so no one can say which reservation it belongs to.
        [
            "a result that names a number for a reservation the original could not have stored under it",
            `INSERT INTO accounts VALUES('legacy-c', 'wallet', 0, 10, 0);
            INSERT INTO reservations VALUES('5', 'legacy-c', 'wallet', 10, 'reserved');
            INSERT INTO results VALUES('kx', '{"ok":true,"request_id":5,"credits":0}')`,
            "belongs to no reservation",
        ],
        // The upgrade drops and rebuilds the old tables, so anything that depends on them would lose data or break
        [
            "another table that deletes its rows with an account",
            `CREATE TABLE notes(id INTEGER PRIMARY KEY, tenant TEXT, account TEXT,
                FOREIGN KEY(tenant, account) REFERENCES accounts(tenant, account) ON DELETE CASCADE);
            INSERT INTO notes(tenant, account) VALUES('legacy-a', 'wallet')`,
            "depends on an old table",
        ],
        [
            "another table that forgets its account",
            `CREATE TABLE notes(id INTEGER PRIMARY KEY, tenant TEXT, account TEXT,
                FOREIGN KEY(tenant, account) REFERENCES accounts(tenant, account) ON DELETE SET NULL);
            INSERT INTO notes(tenant, account) VALUES('legacy-a', 'wallet')`,
            "depends on an old table",
        ],
        [
            "another table with a plain foreign key to an old table",
            `CREATE TABLE notes(id INTEGER PRIMARY KEY, request_id TEXT REFERENCES reservations(request_id));
            INSERT INTO notes(request_id) VALUES('legacy-job')`,
            "depends on an old table",
        ],
        [
            "a view of an old table",
            "CREATE VIEW report AS SELECT tenant, available FROM accounts",
            "depends on an old table",
        ],
        [
            "a trigger of another table that writes to an old table",
            `CREATE TABLE audit(line TEXT);
            CREATE TRIGGER audit_trail AFTER INSERT ON audit BEGIN UPDATE accounts SET spent = spent; END`,
            "depends on an old table",
        ],
        // The new commands cannot name these, so reserved funds would be stranded after the upgrade
        [
            "an account with an empty tenant",
            "INSERT INTO accounts VALUES('', 'wallet', 1, 0, 0)",
            "empty or is not text",
        ],
        [
            "an account with an empty name",
            "INSERT INTO accounts VALUES('legacy-c', '', 1, 0, 0)",
            "empty or is not text",
        ],
        [
            "a reservation with an empty request ID",
            "INSERT INTO accounts VALUES('legacy-c', 'wallet', 0, 10, 0); INSERT INTO reservations VALUES('', 'legacy-c', 'wallet', 10, 'reserved')",
            "empty or is not text",
        ],
        [
            "a reservation whose request ID is binary data",
            "INSERT INTO accounts VALUES('legacy-c', 'wallet', 0, 10, 0); INSERT INTO reservations VALUES(x'7231', 'legacy-c', 'wallet', 10, 'reserved')",
            "empty or is not text",
        ],
        [
            "an account whose tenant is binary data",
            "INSERT INTO accounts VALUES(x'6162', 'wallet', 1, 0, 0)",
            "empty or is not text",
        ],
        [
            "open reservations that add up to more than 64 bits",
            `INSERT INTO accounts VALUES('wide','w',0,${MAX},0);${reservationsOf("wide", "reserved", MANY_LARGEST)}`,
            "reserved",
        ],
        [
            "open reservations one above the reserved balance at the largest safe number",
            `INSERT INTO accounts VALUES('edge','w',0,${MAX},0);${reservationsOf("edge", "reserved", [MAX, 1])}`,
            "reserved",
        ],
        [
            "one more spent than the settled reservations at the largest safe number",
            `INSERT INTO accounts VALUES('edge','w',0,0,${MAX});${reservationsOf("edge", "settled", [MAX - 1])}`,
            "spent",
        ],
    ];

    for (const [problem, sql, words] of damaged) {
        it(`refuses to write, and changes nothing, with ${problem}`, async () => {
            tamper(database.path, sql);
            const hashBefore = hashOf(database.path);

            const refused = await Promise.all([
                initNewAccount(database.path),
                reserveOnB(database.path),
                runCommand(database.path, { op: "settle", ...LEGACY_A, request_id: "legacy-job", actual_usage: 25 }),
            ]);

            assert.deepEqual(
                refused.map(({ exitStatus, output }) => ({
                    exitStatus,
                    code: output.code,
                    // The answer names the rule and nothing from the rows
                    detail: String(output.detail).includes(words),
                })),
                Array(3).fill({ exitStatus: 2, code: "MIGRATION_REFUSED", detail: true })
            );
            assert.equal(hashOf(database.path), hashBefore);
        });
    }

    it("still reads the balances of accounts that are fine", async () => {
        tamper(database.path, "UPDATE accounts SET reserved=41 WHERE tenant='legacy-a'");

        const answer = await runCommand(database.path, { op: "balance", ...LEGACY_B });

        assert.deepEqual(answer.output, balanceOf(100));
    });

    it("answers SCHEMA_UNSUPPORTED for a database from a newer version, for reads and writes", async () => {
        tamper(database.path, "PRAGMA user_version=3");
        const hashBefore = hashOf(database.path);

        const answers = await Promise.all([
            runCommand(database.path, { op: "balance", ...LEGACY_A }),
            initNewAccount(database.path),
        ]);

        assert.deepEqual(
            answers.map(({ exitStatus, output }) => ({ exitStatus, code: output.code })),
            Array(2).fill({ exitStatus: 2, code: "SCHEMA_UNSUPPORTED" })
        );
        assert.equal(hashOf(database.path), hashBefore);
    });
});

describe("old data that looks odd but is valid", () => {
    let database: TestDatabase;

    beforeEach(() => {
        database = createLegacyCopy();
    });

    afterEach(() => database.remove());

    // 1,000 open reservations of 9e12 hold 9e15 reserved, and with 7,199,254,740,991 available the account
    // holds exactly the largest safe number
    const manyReservations = Array.from(
        { length: 1000 },
        (_, n) => `INSERT INTO reservations VALUES('many-${n}','many','wallet',9000000000000,'reserved');`
    ).join("\n");

    const ODD_DATA = `
        INSERT INTO reservations VALUES('zero','legacy-b','wallet',0,'reserved');
        INSERT INTO reservations VALUES('settled-unknown','legacy-b','wallet',30,'settled');
        UPDATE accounts SET available=80, spent=20 WHERE tenant='legacy-b';
        INSERT INTO results VALUES(NULL,'{"ok":true,"request_id":"zero","credits":100}');
        INSERT INTO results VALUES('k-settled','{"ok":true,"request_id":"settled-unknown","credits":100}');
        INSERT INTO accounts VALUES('text-numbers','wallet','100','0','0');
        INSERT INTO accounts VALUES('text-spaces','wallet',' 7 ','0','0');
        INSERT INTO accounts VALUES('text-exponent','wallet','1e2','0','0');
        INSERT INTO accounts VALUES('text-decimal','wallet','100.0','0','0');
        INSERT INTO accounts VALUES('limit','wallet',${MAX},0,0);
        INSERT INTO accounts VALUES('numeric','wallet',7,3,0);
        INSERT INTO reservations VALUES('5.0','numeric','wallet',3,'reserved');
        INSERT INTO results VALUES('k-numeric','{"ok":true,"request_id":5,"credits":7}');
        INSERT INTO accounts VALUES('many','wallet',7199254740991,9000000000000000,0);
        ${manyReservations}`;

    it("is upgraded without losing a row or changing a number", async () => {
        tamper(database.path, ODD_DATA);
        const before = {
            accounts: rowsOf(
                database.path,
                "SELECT tenant, account, available, reserved, spent FROM accounts ORDER BY 1, 2"
            ),
            reservations: rowsOf(
                database.path,
                "SELECT request_id, tenant, account, amount, state FROM reservations ORDER BY 1"
            ),
            results: rowsOf(database.path, "SELECT op_key, result_json FROM results ORDER BY op_key"),
        };

        const accepted = await initNewAccount(database.path);

        assert.deepEqual(
            { accepted: accepted.output, version: versionOf(database.path) },
            { accepted: { ok: true, credits: 5 }, version: 2 }
        );
        assert.deepEqual(
            {
                accounts: rowsOf(
                    database.path,
                    "SELECT tenant, account, available, reserved, spent FROM accounts WHERE tenant <> 'new' ORDER BY 1, 2"
                ),
                reservations: rowsOf(
                    database.path,
                    "SELECT request_id, tenant, account, amount, state FROM reservations ORDER BY 1"
                ),
                results: rowsOf(database.path, "SELECT op_key, result_json FROM results ORDER BY op_key"),
            },
            before
        );
        // Each old result is attached to the reservation it names, including the one named by a number
        assert.deepEqual(
            rowsOf(
                database.path,
                "SELECT op_key, tenant, request_id FROM results WHERE request_id IN ('zero', '5.0', 'settled-unknown') ORDER BY 3"
            ),
            [
                { op_key: "k-numeric", tenant: "numeric", request_id: "5.0" },
                { op_key: "k-settled", tenant: "legacy-b", request_id: "settled-unknown" },
                { op_key: null, tenant: "legacy-b", request_id: "zero" },
            ]
        );
    });

    it("upgrades accounts whose totals reach the edge of 64 bits, with no raw overflow", async () => {
        // Reserving the whole grant and settling it with no usage, 1,100 times, is valid history
        tamper(
            database.path,
            `INSERT INTO accounts VALUES('wide','w',${MAX},0,0);
            ${reservationsOf("wide", "settled", MANY_LARGEST)}
            INSERT INTO accounts VALUES('exact-open','w',0,${MAX},0);
            ${reservationsOf("exact-open", "reserved", [MAX - 1, 1])}
            INSERT INTO accounts VALUES('exact-spent','w',0,0,${MAX});
            ${reservationsOf("exact-spent", "settled", [MAX, 1])}`
        );

        const accepted = await initNewAccount(database.path);

        assert.deepEqual(
            {
                accepted: accepted.output,
                version: versionOf(database.path),
                accounts: rowsOf(
                    database.path,
                    "SELECT tenant, available, reserved, spent, granted FROM accounts WHERE account = 'w' AND tenant <> 'new' ORDER BY 1"
                ),
                reservations: rowsOf(database.path, "SELECT count(*) AS n FROM reservations WHERE account = 'w'"),
            },
            {
                accepted: { ok: true, credits: 5 },
                version: 2,
                accounts: [
                    { tenant: "exact-open", available: 0, reserved: MAX, spent: 0, granted: MAX },
                    { tenant: "exact-spent", available: 0, reserved: 0, spent: MAX, granted: MAX },
                    { tenant: "wide", available: MAX, reserved: 0, spent: 0, granted: MAX },
                ],
                reservations: [{ n: 1100 + 2 + 2 }],
            }
        );
    });

    it("leaves a table and a view that have nothing to do with the credit tables as they are", async () => {
        tamper(
            database.path,
            `CREATE TABLE audit_log(id INTEGER PRIMARY KEY, line TEXT);
            INSERT INTO audit_log(line) VALUES('kept'), ('also kept');
            CREATE VIEW audit_lines AS SELECT line FROM audit_log;`
        );

        const accepted = await initNewAccount(database.path);

        assert.deepEqual(
            {
                accepted: accepted.output,
                version: versionOf(database.path),
                lines: rowsOf(database.path, "SELECT line FROM audit_lines ORDER BY line"),
            },
            { accepted: { ok: true, credits: 5 }, version: 2, lines: [{ line: "also kept" }, { line: "kept" }] }
        );
    });

    it("keeps the grant equation exact at the largest safe number", async () => {
        tamper(database.path, ODD_DATA);

        await initNewAccount(database.path);

        assert.deepEqual(
            {
                limit: (await runCommand(database.path, { op: "balance", tenant_id: "limit", account_id: "wallet" }))
                    .output,
                many: (await runCommand(database.path, { op: "balance", tenant_id: "many", account_id: "wallet" }))
                    .output,
                granted: rowsOf(
                    database.path,
                    "SELECT tenant, granted, grant_source FROM accounts WHERE tenant IN ('limit', 'many') ORDER BY 1"
                ),
                brokenEquation: rowsOf(
                    database.path,
                    "SELECT count(*) AS n FROM accounts WHERE available + reserved + spent <> granted"
                ),
            },
            {
                limit: balanceOf(MAX),
                many: balanceOf(7199254740991, 9000000000000000),
                granted: [
                    { tenant: "limit", granted: MAX, grant_source: "derived_v1" },
                    { tenant: "many", granted: MAX, grant_source: "derived_v1" },
                ],
                brokenEquation: [{ n: 0 }],
            }
        );
    });
});

describe("reservations the original command line made with a number as the request ID", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createTestDatabase();
        await runBaselineCommand(database.path, { op: "init", ...TEST_ACCOUNT, credits: 100 });
    });

    afterEach(() => database.remove());

    const oldReserve = (requestId: string | number, key: string, amount: number) =>
        runBaselineCommand(database.path, {
            op: "reserve",
            ...TEST_ACCOUNT,
            request_id: requestId,
            idempotency_key: key,
            amount,
        });

    const settle = (requestId: string, usage: number) =>
        runCommand(database.path, { op: "settle", ...TEST_ACCOUNT, request_id: requestId, actual_usage: usage });

    const idsOf = (sql: string) => rowsOf(database.path, sql).map((row) => Object.values(row));

    it("upgrades the file, and the old result stays attached to its reservation", async () => {
        await oldReserve(5, "k5", 10);
        // The original binds a number as a real, so the reservation holds the text 5.0 and the result says 5
        assert.deepEqual(idsOf("SELECT request_id FROM reservations"), [["5.0"]]);
        assert.deepEqual(idsOf("SELECT json_type(result_json, '$.request_id') FROM results"), [["integer"]]);

        const accepted = await initNewAccount(database.path);
        const settled = await settle("5.0", 4);

        assert.deepEqual(
            {
                accepted: accepted.output,
                version: versionOf(database.path),
                results: idsOf("SELECT op_key, request_id FROM results WHERE payload IS NULL"),
                settled: settled.output,
                balance: (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output,
            },
            {
                accepted: { ok: true, credits: 5 },
                version: 2,
                results: [["k5", "5.0"]],
                settled: { ok: true, credits: 96 },
                balance: balanceOf(96, 0, 4),
            }
        );
    });

    it("tells apart a reservation made with the number 5 and one made with the text 5", async () => {
        await oldReserve(5, "k-number", 10);
        await oldReserve("5", "k-text", 20);
        assert.deepEqual(idsOf("SELECT request_id FROM reservations ORDER BY 1"), [["5"], ["5.0"]]);

        const accepted = await initNewAccount(database.path);
        const settledNumber = await settle("5.0", 4);
        const settledText = await settle("5", 15);

        assert.deepEqual(
            {
                accepted: accepted.output,
                results: idsOf("SELECT op_key, request_id FROM results WHERE payload IS NULL ORDER BY 1"),
                settledNumber: settledNumber.output,
                settledText: settledText.output,
                balance: (await runCommand(database.path, { op: "balance", ...TEST_ACCOUNT })).output,
            },
            {
                accepted: { ok: true, credits: 5 },
                results: [
                    ["k-number", "5.0"],
                    ["k-text", "5"],
                ],
                settledNumber: { ok: true, credits: 76 },
                settledText: { ok: true, credits: 81 },
                balance: balanceOf(81, 0, 19),
            }
        );
    });
});

describe("an old command line against an upgraded database", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createLegacyCopy();
        await initNewAccount(database.path);
    });

    afterEach(() => database.remove());

    const old: [string, object][] = [
        ["init of an account that exists", { op: "init", ...LEGACY_A, credits: 100 }],
        ["init of a new account", { op: "init", tenant_id: "old", account_id: "wallet", credits: 50 }],
        [
            "reserve with a new key",
            { op: "reserve", ...LEGACY_B, request_id: "o1", idempotency_key: "ok1", amount: 10 },
        ],
        [
            "reserve with a key the new program stored",
            { op: "reserve", ...LEGACY_B, request_id: "o2", idempotency_key: "legacy-reserve-key", amount: 10 },
        ],
        ["settle of the legacy reservation", { op: "settle", ...LEGACY_A, request_id: "legacy-job", actual_usage: 25 }],
        [
            "settle of a reservation that does not exist",
            { op: "settle", ...LEGACY_A, request_id: "nope", actual_usage: 1 },
        ],
    ];

    for (const [name, command] of old) {
        it(`cannot change anything: ${name}`, async () => {
            const before = dumpOf(database.path);

            await runBaselineCommand(database.path, command);

            assert.deepEqual(dumpOf(database.path), before);
        });
    }

    it("cannot change anything when it was already running before the upgrade", async () => {
        const fresh = createLegacyCopy();
        try {
            // The old process reads the balance, waits, and then writes. The upgrade happens while it waits.
            const slowOld = runBaselineCommand(
                fresh.path,
                { op: "reserve", ...LEGACY_B, request_id: "o1", idempotency_key: "ok1", amount: 10 },
                { ASSESSMENT_DELAY_MS: "2000" }
            );
            await sleep(700);
            await initNewAccount(fresh.path);
            const oldAnswer = await slowOld;

            assert.deepEqual(
                {
                    oldAnswer: oldAnswer.output.code,
                    legacyB: rowsOf(fresh.path, "SELECT available, reserved FROM accounts WHERE tenant = 'legacy-b'"),
                    reservations: rowsOf(fresh.path, "SELECT request_id FROM reservations"),
                    version: versionOf(fresh.path),
                },
                {
                    oldAnswer: "ERROR",
                    legacyB: [{ available: 100, reserved: 0 }],
                    reservations: [{ request_id: "legacy-job" }],
                    version: 2,
                }
            );
        } finally {
            fresh.remove();
        }
    });
});

describe("the rules the upgraded database keeps itself", () => {
    let database: TestDatabase;
    let connection: DatabaseSync;

    beforeEach(async () => {
        database = createLegacyCopy();
        await initNewAccount(database.path);
        connection = new DatabaseSync(database.path);
    });

    afterEach(() => {
        connection.close();
        database.remove();
    });

    it("refuses an update from a connection that is not this program", () => {
        for (const sql of [
            "UPDATE accounts SET available = available - 1",
            "UPDATE reservations SET state = 'settled'",
        ]) {
            assert.throws(() => connection.exec(sql), new RegExp(WRITER_FENCE_FUNCTION));
        }
    });

    // An older release that names its columns gets past a changed column count, so only the fence can stop it
    it("refuses an insert or a delete of any credit table, and any change of a stored result", () => {
        const before = dumpOf(database.path);

        for (const sql of [
            "INSERT INTO accounts (tenant, account, available, reserved, spent, granted, grant_source) VALUES ('x', 'wallet', 5, 0, 0, 5, 'init')",
            "INSERT INTO reservations (request_id, tenant, account, amount, state) VALUES ('ghost', 'legacy-b', 'wallet', 50, 'reserved')",
            `INSERT INTO results (tenant, account, op_key, request_id, payload, result_json)
             VALUES ('legacy-a', 'wallet', 'fake', 'legacy-job', '["reserve","legacy-job",40]', '{"ok":true,"request_id":"legacy-job","credits":999}')`,
            "UPDATE results SET result_json = '{}'",
            "DELETE FROM results",
            "DELETE FROM reservations",
            "DELETE FROM accounts WHERE tenant = 'new'",
        ]) {
            assert.throws(() => connection.exec(sql), new RegExp(WRITER_FENCE_FUNCTION), sql);
        }
        assert.deepEqual(dumpOf(database.path), before);
    });

    it("refuses balances that do not add up to the grant, or that are negative", () => {
        connection.function(WRITER_FENCE_FUNCTION, () => 1);

        for (const sql of [
            "UPDATE accounts SET available = available - 1 WHERE tenant = 'legacy-b'",
            "UPDATE accounts SET available = -5, reserved = reserved + 65 WHERE tenant = 'legacy-a'",
        ]) {
            assert.throws(() => connection.exec(sql), /CHECK constraint failed/);
        }
    });

    it("refuses a result or a reservation that points into another scope", () => {
        connection.function(WRITER_FENCE_FUNCTION, () => 1);

        assert.throws(
            () =>
                connection.exec(
                    "INSERT INTO results (tenant, account, op_key, request_id, result_json) VALUES ('legacy-b', 'wallet', 'x', 'legacy-job', '{}')"
                ),
            /FOREIGN KEY constraint failed/
        );
        assert.throws(
            () =>
                connection.exec(
                    "INSERT INTO reservations (request_id, tenant, account, amount, state) VALUES ('r', 'nobody', 'wallet', 1, 'reserved')"
                ),
            /FOREIGN KEY constraint failed/
        );
    });
});

describe("a database upgraded by the build that fenced only updates", () => {
    let database: TestDatabase;

    // Puts an upgraded file back the way the earlier build left it: version 2, two update fences, nothing else
    const asEarlierBuildLeftIt = (path: string) =>
        tamper(
            path,
            `DROP TRIGGER accounts_insert_fence; DROP TRIGGER accounts_delete_fence;
             DROP TRIGGER reservations_insert_fence; DROP TRIGGER reservations_delete_fence;
             DROP TRIGGER results_insert_fence; DROP TRIGGER results_writer_fence; DROP TRIGGER results_delete_fence;`
        );
    const triggerCount = (path: string) =>
        rowsOf(path, "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'trigger'")[0]?.n;

    beforeEach(async () => {
        database = createLegacyCopy();
        await initNewAccount(database.path);
        asEarlierBuildLeftIt(database.path);
    });

    afterEach(() => database.remove());

    it("gets every fence from the next accepted command, keeps its data and stays at version 2", async () => {
        const before = dumpOf(database.path);
        const triggersBefore = triggerCount(database.path);

        const answer = await initNewAccount(database.path);

        assert.deepEqual(
            {
                triggersBefore,
                answer: answer.output,
                version: versionOf(database.path),
                triggers: triggerCount(database.path),
                data: dumpOf(database.path),
            },
            { triggersBefore: 2, answer: { ok: true, credits: 5 }, version: 2, triggers: 9, data: before }
        );
    });

    it("answers a read and is not changed by it", async () => {
        const hashBefore = hashOf(database.path);

        const read = await runCommand(database.path, { op: "balance", ...LEGACY_B });

        assert.deepEqual(
            {
                exitStatus: read.exitStatus,
                output: read.output,
                hashKept: hashOf(database.path) === hashBefore,
                triggers: triggerCount(database.path),
            },
            {
                exitStatus: 0,
                output: { ok: true, credits: 100, available: 100, reserved: 0, spent: 0 },
                hashKept: true,
                triggers: 2,
            }
        );
    });

    it("gets back an update fence a person dropped and did not put back", async () => {
        tamper(database.path, "DROP TRIGGER accounts_writer_fence");

        await initNewAccount(database.path);

        assert.equal(triggerCount(database.path), 9);
        assert.throws(() => tamper(database.path, "UPDATE accounts SET available = available"), /credit_writer_v2/);
    });
});

describe("a fully fenced database", () => {
    let database: TestDatabase;

    beforeEach(async () => {
        database = createLegacyCopy();
        await initNewAccount(database.path);
    });

    afterEach(() => database.remove());

    it("gets back any fence a person dropped, at the next accepted command", async () => {
        tamper(database.path, "DROP TRIGGER results_insert_fence; DROP TRIGGER accounts_delete_fence;");

        await initNewAccount(database.path);

        assert.deepEqual(
            {
                version: versionOf(database.path),
                triggers: rowsOf(database.path, "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'trigger'")[0]?.n,
            },
            { version: 2, triggers: 9 }
        );
    });

    it("keeps its schema, version included, through an accepted command that has nothing to add", async () => {
        const schemaOf = () => ({
            // SQLite adds 1 to schema_version on every change of the schema, even one undone at once
            schemaVersion: rowsOf(database.path, "PRAGMA schema_version")[0]?.schema_version,
            definitions: rowsOf(database.path, "SELECT type, name, sql FROM sqlite_schema ORDER BY name"),
        });
        const before = schemaOf();

        const reserved = await runCommand(database.path, {
            op: "reserve",
            ...LEGACY_B,
            request_id: "j",
            idempotency_key: "jk",
            amount: 1,
        });

        assert.deepEqual(
            { exitStatus: reserved.exitStatus, output: reserved.output, schema: schemaOf() },
            { exitStatus: 0, output: { ok: true, request_id: "j", credits: 99 }, schema: before }
        );
    });
});
