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
