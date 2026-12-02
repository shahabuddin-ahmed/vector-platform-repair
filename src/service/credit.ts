import { ERROR_CODES, FAULT_POINTS, GRANT_SOURCES, OPERATIONS, RESERVATION_STATES } from "../constant.ts";
import { BadRequestException, RejectedException } from "../exception/command-exception.ts";
import { injectFailure, pause } from "../infra/fault.ts";
import { accountsAreReadable, ensureCurrentSchema } from "../infra/migrator.ts";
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
        return this.inTransaction(() => {
            if (!this.creditRepo.findAccount(tenant_id, account_id)) {
                this.creditRepo.insertAccount(tenant_id, account_id, credits, GRANT_SOURCES.INIT);
            }
            return { ok: true, credits: this.accountOf(tenant_id, account_id).available };
        });
    }

    balance({ tenant_id, account_id }: AccountScope): BalanceView {
        // Reading never upgrades the database or creates its tables
        const account = accountsAreReadable() ? this.creditRepo.findAccount(tenant_id, account_id) : undefined;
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
        return this.inTransaction(() => {
            const stored = this.creditRepo.findResult(tenant_id, account_id, idempotency_key);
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
            const payload = JSON.stringify([OPERATIONS.RESERVE, request_id, amount]);
            this.creditRepo.insertResult(
                tenant_id,
                account_id,
                idempotency_key,
                request_id,
                payload,
                JSON.stringify(response)
            );
            return response;
        });
    }

    settle({ tenant_id, account_id, request_id, actual_usage }: SettleInput): CreditView {
        return this.inTransaction(() => {
            const reservation = this.creditRepo.findReservation(tenant_id, account_id, request_id);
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
            this.creditRepo.settleReservation(
                tenant_id,
                account_id,
                request_id,
                RESERVATION_STATES.SETTLED,
                actual_usage
            );
            return { ok: true, credits: this.accountOf(tenant_id, account_id).available };
        });
    }

    // The upgrade comes first in every transaction that changes data, so a refused command upgrades nothing
    private inTransaction<T>(work: () => T): T {
        return withTransaction(() => {
            ensureCurrentSchema();
            return work();
        });
    }

    // The caller has just written the account, so it exists
    private accountOf(tenant: string, account: string): AccountInterface {
        return this.creditRepo.findAccount(tenant, account) as AccountInterface;
    }
}
