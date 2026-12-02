import { readFileSync } from "node:fs";
import {
    ERROR_CODES,
    EXIT_STATUS,
    FAULT_POINTS,
    OPERATIONS,
    SQLITE_BUSY,
    SQLITE_PRIMARY_CODE_MASK,
    USAGE,
} from "./constant.ts";
import { CommandController, type Command } from "./controller/command.ts";
import { createTables, getDatabase, initializeDBConnection } from "./infra/db.ts";
import { isFaultAt } from "./infra/fault.ts";
import { CreditRepo } from "./repo/credit.ts";
import { CreditService } from "./service/credit.ts";

// Operations whose success is saved before the response is sent
const SAVED_OPERATIONS: string[] = [OPERATIONS.RESERVE, OPERATIONS.SETTLE];

// The one place that turns a failure into output. Only the lock timeout is told apart from other errors.
const failureOf = (error: unknown) => {
    const { errcode, message } = error as { errcode?: number; message: string };
    if (((errcode ?? 0) & SQLITE_PRIMARY_CODE_MASK) === SQLITE_BUSY) {
        return { ok: false, code: ERROR_CODES.E_BUSY };
    }
    return { ok: false, code: ERROR_CODES.E_ERROR, detail: message };
};

export const main = (): void => {
    const databasePath = process.argv[2];
    if (!databasePath) {
        throw new Error(USAGE);
    }
    const command: Command = JSON.parse(readFileSync(0, "utf8"));
    initializeDBConnection(databasePath);
    const commandController = new CommandController(new CreditService(new CreditRepo()));

    try {
        // Inside the try, so a lock timeout while creating the tables is answered as BUSY too
        createTables();
        const result = commandController.run(command);
        if (
            isFaultAt(FAULT_POINTS.AFTER_RESULT_BEFORE_RESPONSE) &&
            result.ok &&
            SAVED_OPERATIONS.includes(command.op)
        ) {
            getDatabase().close();
            process.exit(EXIT_STATUS.RESPONSE_LOST);
        }
        console.log(JSON.stringify(result));
        getDatabase().close();
    } catch (error) {
        console.log(JSON.stringify(failureOf(error)));
        try {
            getDatabase().close();
        } catch {
            // The failure is already reported
        }
        process.exitCode = EXIT_STATUS.FAILED;
    }
};
