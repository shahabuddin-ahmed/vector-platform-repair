import { ERROR_CODES, OPERATIONS } from "../constant.ts";
import { BadRequestException, RejectedException } from "../exception/command-exception.ts";
import type {
    AccountScope,
    BalanceView,
    CreditService,
    CreditView,
    InitInput,
    ReserveInput,
    ReserveView,
    SettleInput,
} from "../service/credit.ts";

export type Command =
    | ({ op: typeof OPERATIONS.INIT } & InitInput)
    | ({ op: typeof OPERATIONS.BALANCE } & AccountScope)
    | ({ op: typeof OPERATIONS.RESERVE } & ReserveInput)
    | ({ op: typeof OPERATIONS.SETTLE } & SettleInput);

export type CommandResult = CreditView | BalanceView | ReserveView;

type Input = Record<string, unknown>;

// An id or key: text that can be stored
const textOf = (input: Input, field: string): string => {
    const value = input[field];
    if (typeof value !== "string" || value === "" || !value.isWellFormed()) {
        throw new BadRequestException(`${field} must be a non-empty string`);
    }
    return value;
};

// A key that may be left out, or sent as null
const optionalTextOf = (input: Input, field: string): string | undefined =>
    input[field] === undefined || input[field] === null ? undefined : textOf(input, field);

const wholeNumberOf = (input: Input, field: string, minimum: number): number => {
    const value = input[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
        throw new BadRequestException(`${field} must be a safe integer of at least ${minimum}`);
    }
    return value;
};

export class CommandController {
    private readonly creditService: CreditService;

    constructor(creditService: CreditService) {
        this.creditService = creditService;
    }

    // Checks the whole command and keeps only the fields its operation uses. It runs before the database is opened.
    parse(raw: unknown): Command {
        if (raw === null) {
            throw new BadRequestException("command must be a JSON object");
        }
        // A value that is not an object has no op, so it ends as an unknown operation below
        const input = raw as Input;
        switch (input.op) {
            case OPERATIONS.INIT:
                return {
                    op: OPERATIONS.INIT,
                    tenant_id: textOf(input, "tenant_id"),
                    account_id: textOf(input, "account_id"),
                    credits: wholeNumberOf(input, "credits", 1),
                };
            case OPERATIONS.BALANCE:
                return {
                    op: OPERATIONS.BALANCE,
                    tenant_id: textOf(input, "tenant_id"),
                    account_id: textOf(input, "account_id"),
                };
            case OPERATIONS.RESERVE:
                return {
                    op: OPERATIONS.RESERVE,
                    tenant_id: textOf(input, "tenant_id"),
                    account_id: textOf(input, "account_id"),
                    request_id: textOf(input, "request_id"),
                    idempotency_key: textOf(input, "idempotency_key"),
                    amount: wholeNumberOf(input, "amount", 1),
                };
            case OPERATIONS.SETTLE:
                return {
                    op: OPERATIONS.SETTLE,
                    tenant_id: textOf(input, "tenant_id"),
                    account_id: textOf(input, "account_id"),
                    request_id: textOf(input, "request_id"),
                    idempotency_key: optionalTextOf(input, "idempotency_key"),
                    actual_usage: wholeNumberOf(input, "actual_usage", 0),
                };
            default:
                throw new RejectedException(ERROR_CODES.E_UNKNOWN_OPERATION);
        }
    }

    run(command: Command): CommandResult {
        switch (command.op) {
            case OPERATIONS.INIT:
                return this.creditService.init(command);
            case OPERATIONS.BALANCE:
                return this.creditService.balance(command);
            case OPERATIONS.RESERVE:
                return this.creditService.reserve(command);
            case OPERATIONS.SETTLE:
                return this.creditService.settle(command);
        }
    }
}
