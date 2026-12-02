export const OPERATIONS = {
    INIT: "init",
    BALANCE: "balance",
    RESERVE: "reserve",
    SETTLE: "settle",
} as const;

// The key is the name used in code, the value is what the command line prints
export const ERROR_CODES = {
    E_NOT_FOUND: "NOT_FOUND",
    E_INSUFFICIENT: "INSUFFICIENT",
    E_UNKNOWN_OPERATION: "UNKNOWN_OPERATION",
    E_INVALID_INPUT: "INVALID_INPUT",
    // The command contradicts what is stored: a key, a request ID or a grant used with other data
    E_CONFLICT: "CONFLICT",
    // The command may be a repeat, but what is stored cannot show it (old results hold no payload)
    E_UNVERIFIABLE: "UNVERIFIABLE",
    E_MIGRATION_REFUSED: "MIGRATION_REFUSED",
    E_SCHEMA_UNSUPPORTED: "SCHEMA_UNSUPPORTED",
    E_BUSY: "BUSY",
    E_ERROR: "ERROR",
} as const;
export type ERROR_CODES = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const RESERVATION_STATES = {
    RESERVED: "reserved",
    SETTLED: "settled",
} as const;

// Where the grant of an account comes from: given by init, or worked out from an old account's balances
export const GRANT_SOURCES = {
    INIT: "init",
    DERIVED_V1: "derived_v1",
} as const;

export const EXIT_STATUS = {
    // Also the status of a command the service refused, such as NOT_FOUND: the answer is in the JSON
    SUCCEEDED: 0,
    // The command could not be read or the database could not be opened
    NOT_STARTED: 1,
    FAILED: 2,
    // The command succeeded and was saved, but its response was never sent
    RESPONSE_LOST: 86,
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

// Settings that make a command slow or break it on purpose, so tests can reach the cases that are hard to time
export const FAULT_SETTINGS = {
    DELAY_MS: "ASSESSMENT_DELAY_MS",
    FAIL_AT: "ASSESSMENT_FAIL_AT",
} as const;

export const FAULT_POINTS = {
    AFTER_ACCOUNT_UPDATE: "after-account-update",
    AFTER_RESULT_BEFORE_RESPONSE: "after-result-before-response",
} as const;
export type FAULT_POINTS = (typeof FAULT_POINTS)[keyof typeof FAULT_POINTS];

export const USAGE = "Usage: node src/cli.mjs <db-path>; JSON command on stdin";
