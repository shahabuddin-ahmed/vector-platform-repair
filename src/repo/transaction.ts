import { getDatabase } from "../infra/db.ts";

// BEGIN IMMEDIATE takes the write lock before the first read, so two commands cannot both read the same balance.
// A command that returns is committed; an exception, including a refusal, undoes everything. Every statement inside
// work runs on the same connection, so it is inside the transaction. work must not be async.
export const withTransaction = <T>(work: () => T): T => {
    const database = getDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
        const response = work();
        database.exec("COMMIT");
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
