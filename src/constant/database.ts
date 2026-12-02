export const RESERVATION_STATES = {
    RESERVED: "reserved",
    SETTLED: "settled",
} as const;

// Where the grant of an account comes from: given by init, or worked out from an old account's balances
export const GRANT_SOURCES = {
    INIT: "init",
    DERIVED_V1: "derived_v1",
} as const;

// How long a command waits for another writer before it answers BUSY
export const BUSY_TIMEOUT_MS = 10_000;
// SQLite's result code for "database is locked". An extended code has it in the lowest byte.
export const SQLITE_BUSY = 5;
export const SQLITE_PRIMARY_CODE_MASK = 255;
// SQLite's result code for a broken CHECK, UNIQUE or FOREIGN KEY rule
export const SQLITE_CONSTRAINT = 19;

// The database layout this program writes, kept in PRAGMA user_version. Layouts 0 and 1 are the old one.
export const CURRENT_SCHEMA_VERSION = 2;
// Every update of a credit table calls this function, through a trigger, and only this program defines it.
// A connection without it, such as the old command line, cannot change the data.
export const WRITER_FENCE_FUNCTION = "credit_writer_v2";
