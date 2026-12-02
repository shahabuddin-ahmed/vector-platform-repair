import { getDatabase } from "../infra/db.ts";

// BEGIN IMMEDIATE takes the write lock before the first read, so two commands cannot both read the same balance.
// Only a response with ok: true is committed: an error or a refusal undoes everything. Every statement inside
// work runs on the same connection, so it is inside the transaction.
export const withTransaction = <T extends { ok: boolean }>(work: () => T): T => {
    const database = getDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
        const response = work();
        database.exec(response.ok === true ? "COMMIT" : "ROLLBACK");
        return response;
    } catch (error) {
        try {
            database.exec("ROLLBACK");
        } catch {
            // The first error is the one to report
        }
        throw error;
    }
};
