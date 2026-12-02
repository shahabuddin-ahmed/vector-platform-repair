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
import { CommandController } from "./controller/command.ts";
import { BadRequestException, CommandException, UnavailableException } from "./exception/command-exception.ts";
import { createTables, getDatabase, initializeDBConnection } from "./infra/db.ts";
import { isFaultAt } from "./infra/fault.ts";
import { CreditRepo } from "./repo/credit.ts";
import { CreditService } from "./service/credit.ts";

// Operations whose success is saved before the response is sent
const SAVED_OPERATIONS: string[] = [OPERATIONS.RESERVE, OPERATIONS.SETTLE];

const isBusy = (error: unknown): boolean =>
    (((error as { errcode?: number }).errcode ?? 0) & SQLITE_PRIMARY_CODE_MASK) === SQLITE_BUSY;

// The one place that turns a failure into output and an exit status
const answerTo = (error: unknown) => {
    const exception = isBusy(error) ? new UnavailableException(ERROR_CODES.E_BUSY) : error;
    if (exception instanceof CommandException) {
        const { code, detail, exitStatus } = exception;
        return { exitStatus, output: { ok: false, code, ...(detail === undefined ? {} : { detail }) } };
    }
    const detail = (error as { message: string }).message;
    return { exitStatus: EXIT_STATUS.FAILED, output: { ok: false, code: ERROR_CODES.E_ERROR, detail } };
};

const readCommand = (): unknown => {
    try {
        return JSON.parse(readFileSync(0, "utf8"));
    } catch {
        throw new BadRequestException("The command is not valid JSON", EXIT_STATUS.NOT_STARTED);
    }
};

const execute = (): void => {
    const databasePath = process.argv[2];
    if (!databasePath) {
        throw new BadRequestException(USAGE, EXIT_STATUS.NOT_STARTED);
    }
    const commandController = new CommandController(new CreditService(new CreditRepo()));
    // The command is checked before the database is opened, so an invalid one never touches the file
    const command = commandController.parse(readCommand());
    try {
        initializeDBConnection(databasePath);
    } catch (error) {
        throw new CommandException(ERROR_CODES.E_ERROR, EXIT_STATUS.NOT_STARTED, (error as Error).message);
    }
    // Inside the same error handling as the command, so a lock timeout here is answered as BUSY too
    createTables();
    const result = commandController.run(command);
    if (isFaultAt(FAULT_POINTS.AFTER_RESULT_BEFORE_RESPONSE) && SAVED_OPERATIONS.includes(command.op)) {
        getDatabase().close();
        process.exit(EXIT_STATUS.RESPONSE_LOST);
    }
    console.log(JSON.stringify(result));
    getDatabase().close();
};

export const main = (): void => {
    try {
        execute();
    } catch (error) {
        const { output, exitStatus } = answerTo(error);
        console.log(JSON.stringify(output));
        try {
            getDatabase().close();
        } catch {
            // The failure is already reported
        }
        process.exitCode = exitStatus;
    }
};
