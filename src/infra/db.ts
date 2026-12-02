import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { BUSY_TIMEOUT_MS, SQLITE_PRIMARY_CODE_MASK, WRITER_FENCE_FUNCTION } from "../constant/database.ts";

let database: DatabaseSync | undefined;

// A command waits up to BUSY_TIMEOUT_MS for another writer, then fails with a lock error
export const initializeDBConnection = (databasePath: string): DatabaseSync => {
    database = new DatabaseSync(databasePath);
    database.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
    // Updates of the credit tables call this function through triggers. A program that does not define it, such as
    // the old command line, cannot change the data of an upgraded database.
    database.function(WRITER_FENCE_FUNCTION, () => 1);
    return database;
};

// Whether an error came from SQLite with this result code, or an extended code that starts with it
export const hasResultCode = (error: unknown, code: number): boolean =>
    (((error as { errcode?: number }).errcode ?? 0) & SQLITE_PRIMARY_CODE_MASK) === code;

export const getDatabase = (): DatabaseSync => {
    if (!database) {
        throw new Error("The database is not open");
    }
    return database;
};

// schema.sql only creates what is missing. It writes, so it waits for the lock like any other write.
export const createTables = (): void => {
    getDatabase().exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
};
