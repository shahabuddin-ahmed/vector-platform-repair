import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { BUSY_TIMEOUT_MS } from "../constant.ts";

let database: DatabaseSync | undefined;

// A command waits up to BUSY_TIMEOUT_MS for another writer, then fails with a lock error
export const initializeDBConnection = (databasePath: string): DatabaseSync => {
    database = new DatabaseSync(databasePath);
    database.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
    return database;
};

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
