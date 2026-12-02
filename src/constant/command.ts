export const OPERATIONS = {
    INIT: "init",
    BALANCE: "balance",
    RESERVE: "reserve",
    SETTLE: "settle",
} as const;

export const USAGE = "Usage: node src/cli.mjs <db-path>; JSON command on stdin";
