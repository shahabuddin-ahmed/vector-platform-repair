import type { DatabaseSync } from "node:sqlite";
import { WRITER_FENCE_FUNCTION } from "../../constant/database.ts";

// Puts the fence on every row write to the credit tables: insert, update and delete of accounts, reservations and
// results. ALTER TABLE and DROP TABLE are not row writes and are not fenced.
// The first upgrade fenced only updates of accounts and reservations. An older build, or any other program, could still
// insert a reservation or a stored result, or delete one, without the account changing. A stored result inserted that
// way was then replayed as a genuine answer. With all nine fences a connection that does not define the fence function
// cannot insert, update or delete a row of these tables.
//
// It runs in the transaction of every command that changes data, and adds only the fences that are missing, so it
// changes nothing when all nine are there. It adds triggers and changes no table, so the schema version stays 2: the
// build of the earlier submission, which defines the same function, still runs on the file, and a rollback to it is
// not an outage. A fence a person dropped to repair a copy by hand comes back with the next accepted command.

const FENCED: [table: string, event: string][] = [
    ["accounts", "INSERT"],
    ["accounts", "UPDATE"],
    ["accounts", "DELETE"],
    ["reservations", "INSERT"],
    ["reservations", "UPDATE"],
    ["reservations", "DELETE"],
    ["results", "INSERT"],
    ["results", "UPDATE"],
    ["results", "DELETE"],
];

// The first upgrade named its two update triggers <table>_writer_fence, and they keep those names
const fenceTriggerName = (table: string, event: string): string =>
    event === "UPDATE" ? `${table}_writer_fence` : `${table}_${event.toLowerCase()}_fence`;

export const ensureWriterFences = (database: DatabaseSync): void => {
    for (const [table, event] of FENCED) {
        database.exec(
            `CREATE TRIGGER IF NOT EXISTS ${fenceTriggerName(table, event)} BEFORE ${event} ON ${table}
             BEGIN SELECT ${WRITER_FENCE_FUNCTION}(); END;`
        );
    }
};
