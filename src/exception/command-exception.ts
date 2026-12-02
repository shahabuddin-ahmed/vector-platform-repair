import { ERROR_CODES } from "../constant/error.ts";
import { EXIT_STATUS } from "../constant/exit.ts";

// Base of every failure the command line answers on purpose; app.ts turns these fields into the output
export class CommandException extends Error {
    readonly code: ERROR_CODES;
    readonly exitStatus: number;
    // Fixed text that names a field or a rule, never a value
    readonly detail: string | undefined;

    constructor(code: ERROR_CODES, exitStatus: number, detail?: string) {
        super(detail ?? code);
        this.code = code;
        this.exitStatus = exitStatus;
        this.detail = detail;
    }
}

// A command that cannot be done, answered as a normal result (exit status 0)
export class RejectedException extends CommandException {
    constructor(code: ERROR_CODES) {
        super(code, EXIT_STATUS.SUCCEEDED);
    }
}

export class BadRequestException extends CommandException {
    constructor(detail: string, exitStatus: number = EXIT_STATUS.FAILED) {
        super(ERROR_CODES.E_INVALID_INPUT, exitStatus, detail);
    }
}

// CONFLICT or UNVERIFIABLE. The detail names the rule, never a value of the command.
export class ConflictException extends CommandException {
    constructor(code: ERROR_CODES, detail: string) {
        super(code, EXIT_STATUS.FAILED, detail);
    }
}

// The command is fine, but the database cannot take it now
export class UnavailableException extends CommandException {
    constructor(code: ERROR_CODES, detail?: string) {
        super(code, EXIT_STATUS.FAILED, detail);
    }
}
