import { ERROR_CODES, FAULT_POINTS, RESERVATION_STATES } from "../constant.ts";
import { BadRequestException, RejectedException } from "../exception/command-exception.ts";
import { injectFailure, pause } from "../infra/fault.ts";
import { CreditRepo, type AccountInterface } from "../repo/credit.ts";
import { withTransaction } from "../repo/transaction.ts";

// The fields are named as the command line receives them
export interface AccountScope {
    tenant_id: string;
    account_id: string;
}

export interface InitInput extends AccountScope {
    credits: number;
}

export interface ReserveInput extends AccountScope {
    request_id: string;
    idempotency_key: string;
    amount: number;
}

export interface SettleInput extends AccountScope {
    request_id: string;
    // Checked, but not used until a settlement is tied to its key
    idempotency_key?: string | undefined;
    actual_usage: number;
}

export interface CreditView {
    ok: true;
    credits: number;
}

export interface BalanceView extends CreditView {
    available: number;
    reserved: number;
    spent: number;
}

export interface ReserveView extends CreditView {
    request_id: string;
}

export class CreditService {
    private readonly creditRepo: CreditRepo;

    constructor(creditRepo: CreditRepo) {
        this.creditRepo = creditRepo;
    }

    init({ tenant_id, account_id, credits }: InitInput): CreditView {
        return withTransaction(() => {
            if (!this.creditRepo.findAccount(tenant_id, account_id)) {
                this.creditRepo.insertAccount(tenant_id, account_id, credits);
            }
            return { ok: true, credits: this.accountOf(tenant_id, account_id).available };
        });
    }

    balance({ tenant_id, account_id }: AccountScope): BalanceView {
        const account = this.creditRepo.findAccount(tenant_id, account_id);
        if (!account) {
            throw new RejectedException(ERROR_CODES.E_NOT_FOUND);
        }
        return {
            ok: true,
            credits: account.available,
            available: account.available,
            reserved: account.reserved,
            spent: account.spent,
        };
    }

    reserve({ tenant_id, account_id, request_id, idempotency_key, amount }: ReserveInput): ReserveView {
        return withTransaction(() => {
            const stored = this.creditRepo.findResult(idempotency_key);
            if (stored) {
                return JSON.parse(stored.resultJson);
            }
            const account = this.creditRepo.findAccount(tenant_id, account_id);
            if (!account) {
                throw new RejectedException(ERROR_CODES.E_NOT_FOUND);
            }
            if (account.available < amount) {
                throw new RejectedException(ERROR_CODES.E_INSUFFICIENT);
            }
            pause();
            this.creditRepo.reserveFunds(tenant_id, account_id, amount);
            injectFailure(FAULT_POINTS.AFTER_ACCOUNT_UPDATE);
            this.creditRepo.insertReservation(request_id, tenant_id, account_id, amount, RESERVATION_STATES.RESERVED);
            const response: ReserveView = {
                ok: true,
                request_id,
                credits: this.accountOf(tenant_id, account_id).available,
            };
            this.creditRepo.insertResult(idempotency_key, JSON.stringify(response));
            return response;
        });
    }

    settle({ tenant_id, account_id, request_id, actual_usage }: SettleInput): CreditView {
        return withTransaction(() => {
            const reservation = this.creditRepo.findReservation(request_id);
            if (!reservation) {
                throw new RejectedException(ERROR_CODES.E_NOT_FOUND);
            }
            if (actual_usage > reservation.amount) {
                throw new BadRequestException("actual_usage must not be more than the reserved amount");
            }
            this.creditRepo.settleFunds(
                tenant_id,
                account_id,
                reservation.amount - actual_usage,
                reservation.amount,
                actual_usage
            );
            injectFailure(FAULT_POINTS.AFTER_ACCOUNT_UPDATE);
            this.creditRepo.updateReservationState(request_id, RESERVATION_STATES.SETTLED);
            return { ok: true, credits: this.accountOf(tenant_id, account_id).available };
        });
    }

    // The caller has just written the account, so it exists
    private accountOf(tenant: string, account: string): AccountInterface {
        return this.creditRepo.findAccount(tenant, account) as AccountInterface;
    }
}
