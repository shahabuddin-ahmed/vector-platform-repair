import { CURRENT_SCHEMA_VERSION, SQLITE_CONSTRAINT } from "../constant/database.ts";
import { ERROR_CODES } from "../constant/error.ts";
import { UnavailableException } from "../exception/command-exception.ts";
import { createTables, getDatabase, hasResultCode } from "./db.ts";
import { upgradeToVersion2 } from "./migrations/20261202000001-scope-and-constrain-credit-tables.ts";
import { ensureWriterFences } from "./migrations/20261211000001-fence-inserts-and-deletes.ts";

const schemaVersion = (): number =>
    (getDatabase().prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

const unsupported = () =>
    new UnavailableException(
        ERROR_CODES.E_SCHEMA_UNSUPPORTED,
        "The database was written by a newer version of this program"
    );

// Called at the start of the transaction of every command that changes data. Versions 0 and 1 are the same old
// layout: a database made by the old command line is at 0, the supplied legacy database at 1.
export const ensureCurrentSchema = (): void => {
    const version = schemaVersion();
    if (version > CURRENT_SCHEMA_VERSION) {
        throw unsupported();
    }
    if (version < CURRENT_SCHEMA_VERSION) {
        // Creates what a new or half-made database is missing, so one path upgrades them all
        createTables();
        try {
            upgradeToVersion2(getDatabase());
        } catch (error) {
            // A rule of the new tables stopped a row the checks let through: refuse, as for any other damaged data
            if (hasResultCode(error, SQLITE_CONSTRAINT)) {
                throw new UnavailableException(
                    ERROR_CODES.E_MIGRATION_REFUSED,
                    "The database cannot be upgraded: a stored row breaks a rule of the new tables"
                );
            }
            throw error;
        }
    }
    // Every write puts back any fence that is missing; with all nine in place this changes nothing
    ensureWriterFences(getDatabase());
};

// For commands that only read: never upgrades and never creates tables. False when there is nothing to read.
export const accountsAreReadable = (): boolean => {
    if (schemaVersion() > CURRENT_SCHEMA_VERSION) {
        throw unsupported();
    }
    return (
        getDatabase().prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'accounts'").get() !==
        undefined
    );
};
