import type { DatabaseSync } from "node:sqlite";
import { WRITER_FENCE_FUNCTION } from "../../constant/database.ts";
import { ERROR_CODES } from "../../constant/error.ts";
import { UnavailableException } from "../../exception/command-exception.ts";

// Moves the old tables (accounts, reservations, results) to version 2 in place:
// - a request ID and a key belong to one tenant and account, and the database rejects anything that points elsewhere
// - the grant is stored, and the balances must add up to it
// - an old process can no longer change the data
// It runs inside the transaction of the first accepted command, so a refusal or a failure leaves the file as it was.
// Every number is checked and compared by SQLite itself, in exact 64-bit integers, never as a JavaScript number.

const LARGEST = Number.MAX_SAFE_INTEGER;

const OLD_COLUMNS: Record<string, string[]> = {
    accounts: ["tenant", "account", "available", "reserved", "spent"],
    reservations: ["request_id", "tenant", "account", "amount", "state"],
    results: ["op_key", "result_json"],
};

// The request ID a stored result names, as the original stored it in the reservation. The original bound a number as a
// real, so a reservation made with the number 5 holds the text '5.0' while its result says 5. Text stays as it is, so
// the number 5 and the text "5" name different reservations.
const RESULT_OWNER = `CASE WHEN json_type(o.result_json, '$.request_id') IN ('integer', 'real')
                         THEN CAST(CAST(json_extract(o.result_json, '$.request_id') AS REAL) AS TEXT)
                         ELSE json_extract(o.result_json, '$.request_id') END`;

// [what is wrong, SQL that counts the rows where it is]. Each rule assumes the ones before it hold.
// The two rules that add up reservations use total(), never sum(): sum() fails with "integer overflow" once the
// amounts pass 2^63, and that is valid history (an account can reserve and settle its whole grant over 1,024 times).
// total() adds as floating point and cannot fail. The comparison stays exact, because the other side is at most LARGEST:
// a true total up to LARGEST is added exactly, and a larger one is at least 2^53, so it can never equal or fall
// below a balance of at most LARGEST.
const RULES: [string, string][] = [
    [
        // The new commands accept only non-empty text, so a reservation under anything else could never be settled
        "an account or reservation ID is empty or is not text",
        `SELECT (SELECT count(*) FROM accounts
                 WHERE typeof(tenant) <> 'text' OR typeof(account) <> 'text' OR tenant = '' OR account = '')
              + (SELECT count(*) FROM reservations
                 WHERE typeof(request_id) <> 'text' OR typeof(tenant) <> 'text' OR typeof(account) <> 'text'
                    OR request_id = '' OR tenant = '' OR account = '') AS n`,
    ],
    [
        `an account balance is not a whole number from 0 to ${LARGEST}`,
        `SELECT count(*) AS n FROM accounts
         WHERE typeof(available) <> 'integer' OR typeof(reserved) <> 'integer' OR typeof(spent) <> 'integer'
            OR available NOT BETWEEN 0 AND ${LARGEST} OR reserved NOT BETWEEN 0 AND ${LARGEST}
            OR spent NOT BETWEEN 0 AND ${LARGEST}`,
    ],
    [
        `the balances of an account add up to more than ${LARGEST}`,
        `SELECT count(*) AS n FROM accounts WHERE available + reserved + spent > ${LARGEST}`,
    ],
    [
        `a reservation amount is not a whole number from 0 to ${LARGEST}`,
        `SELECT count(*) AS n FROM reservations WHERE typeof(amount) <> 'integer' OR amount NOT BETWEEN 0 AND ${LARGEST}`,
    ],
    [
        "a reservation has a state other than reserved or settled",
        "SELECT count(*) AS n FROM reservations WHERE state NOT IN ('reserved', 'settled')",
    ],
    [
        "a reservation belongs to an account that does not exist",
        `SELECT count(*) AS n FROM reservations r
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.tenant = r.tenant AND a.account = r.account)`,
    ],
    [
        "the reserved credits of an account differ from its open reservations",
        `SELECT count(*) AS n FROM accounts a
         WHERE a.reserved <> (SELECT total(r.amount) FROM reservations r
                              WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'reserved')`,
    ],
    [
        "an account has spent more than its settled reservations",
        `SELECT count(*) AS n FROM accounts a
         WHERE a.spent > (SELECT total(r.amount) FROM reservations r
                          WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'settled')`,
    ],
    [
        "a stored result is not JSON or belongs to no reservation",
        `SELECT count(*) AS n FROM results o
         WHERE CASE WHEN json_valid(o.result_json)
                    THEN NOT EXISTS (SELECT 1 FROM reservations r WHERE r.request_id = ${RESULT_OWNER})
                    ELSE 1 END`,
    ],
];

// The new tables are built beside the old ones, so nothing is lost before everything has been copied and checked.
// The grant of an old account is not recorded anywhere: it is taken as the sum of its balances, marked derived_v1.
const BUILD_AND_COPY = `
    CREATE TABLE accounts_new(
        tenant TEXT NOT NULL,
        account TEXT NOT NULL,
        available INTEGER NOT NULL CHECK(typeof(available) = 'integer' AND available >= 0),
        reserved INTEGER NOT NULL CHECK(typeof(reserved) = 'integer' AND reserved >= 0),
        spent INTEGER NOT NULL CHECK(typeof(spent) = 'integer' AND spent >= 0),
        granted INTEGER NOT NULL CHECK(typeof(granted) = 'integer' AND granted BETWEEN 0 AND ${LARGEST}),
        grant_source TEXT NOT NULL CHECK(grant_source IN ('init', 'derived_v1')),
        PRIMARY KEY(tenant, account),
        CHECK(available + reserved + spent = granted)
    );
    CREATE TABLE reservations_new(
        request_id TEXT NOT NULL,
        tenant TEXT NOT NULL,
        account TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK(typeof(amount) = 'integer' AND amount BETWEEN 0 AND ${LARGEST}),
        state TEXT NOT NULL CHECK(state IN ('reserved', 'settled')),
        actual_usage INTEGER CHECK(actual_usage IS NULL OR (typeof(actual_usage) = 'integer' AND actual_usage BETWEEN 0 AND amount)),
        PRIMARY KEY(tenant, account, request_id),
        FOREIGN KEY(tenant, account) REFERENCES accounts_new(tenant, account),
        CHECK(state = 'settled' OR actual_usage IS NULL)
    );
    CREATE TABLE results_new(
        tenant TEXT NOT NULL,
        account TEXT NOT NULL,
        op_key TEXT,
        request_id TEXT NOT NULL,
        payload TEXT,
        result_json TEXT NOT NULL,
        UNIQUE(tenant, account, op_key),
        FOREIGN KEY(tenant, account, request_id) REFERENCES reservations_new(tenant, account, request_id)
    );
    INSERT INTO accounts_new
        SELECT tenant, account, available, reserved, spent, available + reserved + spent, 'derived_v1' FROM accounts;
    INSERT INTO reservations_new
        SELECT request_id, tenant, account, amount, state, NULL FROM reservations;
    INSERT INTO results_new (tenant, account, op_key, request_id, payload, result_json)
        SELECT r.tenant, r.account, o.op_key, r.request_id, NULL, o.result_json
        FROM results o JOIN reservations r ON r.request_id = ${RESULT_OWNER}
        ORDER BY o.rowid;`;

// What the copy must have kept. These hold when the rules above held; they catch a mistake in this file.
const COPY_CHECKS: [string, string][] = [
    [
        "a row was lost while copying",
        `SELECT (SELECT count(*) FROM accounts) <> (SELECT count(*) FROM accounts_new)
             OR (SELECT count(*) FROM reservations) <> (SELECT count(*) FROM reservations_new)
             OR (SELECT count(*) FROM results) <> (SELECT count(*) FROM results_new) AS n`,
    ],
    [
        "a balance changed while copying",
        `SELECT count(*) AS n FROM accounts o JOIN accounts_new n ON n.tenant = o.tenant AND n.account = o.account
         WHERE n.available <> o.available OR n.reserved <> o.reserved OR n.spent <> o.spent`,
    ],
    [
        "a grant is not the sum of its balances",
        "SELECT count(*) AS n FROM accounts_new WHERE available + reserved + spent <> granted",
    ],
];

// The old tables go and the new ones take their names, so the foreign keys end up naming accounts and reservations.
// Every later update of the credit tables calls the fence function, which only this program defines.
const SWAP = `
    DROP TABLE results;
    DROP TABLE reservations;
    DROP TABLE accounts;
    ALTER TABLE accounts_new RENAME TO accounts;
    ALTER TABLE reservations_new RENAME TO reservations;
    ALTER TABLE results_new RENAME TO results;
    CREATE TRIGGER accounts_writer_fence BEFORE UPDATE ON accounts BEGIN SELECT ${WRITER_FENCE_FUNCTION}(); END;
    CREATE TRIGGER reservations_writer_fence BEFORE UPDATE ON reservations BEGIN SELECT ${WRITER_FENCE_FUNCTION}(); END;`;

// Dropping an old table deletes the rows other tables link to it (ON DELETE CASCADE, SET NULL) and breaks views and
// triggers that name it. The upgrade leaves unrelated tables alone, so it stops when something is related.
const DEPENDENTS = `
    SELECT count(*) AS n FROM sqlite_schema s
    WHERE s.name NOT IN ('accounts', 'reservations', 'results') AND s.tbl_name NOT IN ('accounts', 'reservations', 'results')
      AND (
        (s.type = 'table' AND EXISTS (SELECT 1 FROM pragma_foreign_key_list(s.name) f
                                      WHERE lower(f."table") IN ('accounts', 'reservations', 'results')))
        OR (s.type IN ('view', 'trigger') AND (lower(s.sql) LIKE '%accounts%' OR lower(s.sql) LIKE '%reservations%'
                                               OR lower(s.sql) LIKE '%results%'))
      )`;

const refuse = (problem: string): never => {
    // The text names the rule and nothing from the rows
    throw new UnavailableException(ERROR_CODES.E_MIGRATION_REFUSED, `The database cannot be upgraded: ${problem}`);
};

const countOf = (database: DatabaseSync, sql: string): number => (database.prepare(sql).get() as { n: number }).n;

export const upgradeToVersion2 = (database: DatabaseSync): void => {
    for (const [table, columns] of Object.entries(OLD_COLUMNS)) {
        const found = database.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all();
        if (found.map((column) => column.name).join() !== columns.join()) {
            refuse("an old table has columns this upgrade does not know");
        }
    }
    // The tables are rebuilt, so anything attached to them would be lost without a word
    const attached = `SELECT count(*) AS n FROM sqlite_schema
                      WHERE type IN ('index', 'trigger') AND tbl_name IN ('accounts', 'reservations', 'results')
                        AND name NOT LIKE 'sqlite_autoindex_%'`;
    if (countOf(database, attached) > 0) {
        refuse("an old table has an index or trigger this upgrade does not know");
    }
    if (countOf(database, DEPENDENTS) > 0) {
        refuse("a table, view or trigger outside the credit tables depends on an old table");
    }
    if ((database.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok") {
        refuse("the database failed its integrity check");
    }
    for (const [problem, sql] of RULES) {
        if (countOf(database, sql) > 0) {
            refuse(problem);
        }
    }

    database.exec(BUILD_AND_COPY);
    for (const [problem, sql] of COPY_CHECKS) {
        if (countOf(database, sql) > 0) {
            refuse(problem);
        }
    }
    database.exec(SWAP);
    if (database.prepare("PRAGMA foreign_key_check").all().length > 0) {
        refuse("a foreign key is broken after the upgrade");
    }
    database.exec("PRAGMA user_version = 2");
};
