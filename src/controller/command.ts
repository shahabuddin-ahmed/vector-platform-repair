import { ERROR_CODES, OPERATIONS } from "../constant.ts";
import type {
    BalanceView,
    CreditService,
    CreditView,
    InitInput,
    RejectedView,
    ReserveInput,
    ReserveView,
    SettleInput,
} from "../service/credit.ts";

// What the command line is given. The fields are not checked yet: each is passed on as it arrives.
export interface Command extends InitInput, ReserveInput, SettleInput {
    op: string;
}

export type CommandResult = CreditView | BalanceView | ReserveView | RejectedView;

export class CommandController {
    private readonly creditService: CreditService;

    constructor(creditService: CreditService) {
        this.creditService = creditService;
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
            default:
                return { ok: false, code: ERROR_CODES.E_UNKNOWN_OPERATION };
        }
    }
}
