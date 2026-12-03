import { OPERATIONS } from "../constant/command.ts";
import { GRANT_SOURCES, RESERVATION_STATES } from "../constant/database.ts";
import { FAULT_POINTS } from "../constant/env.ts";
import { ERROR_CODES } from "../constant/error.ts";
import { BadRequestException, ConflictException, RejectedException } from "../exception/command-exception.ts";
import { injectFailure, pause } from "../infra/fault.ts";
import { accountsAreReadable, ensureCurrentSchema } from "../infra/migrator.ts";
import type { AccountInterface } from "../model/account.ts";
import type { ReservationInterface } from "../model/reservation.ts";
import type { ResultInterface } from "../model/result.ts";
import { CreditRepo } from "../repo/credit.ts";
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
    // Left out or null: the settlement is still stored, under no key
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
    // Present when the answer is an old result that nothing but its own text vouches for
    legacy_unverified?: true;
}

// What the command line says about a command it will not run. Each names a rule and holds nothing of the command.
const KEY_USED_ELSEWHERE = "The idempotency key was already used for a different command";
const REQUEST_ID_USED_ELSEWHERE = "The request ID already holds a reservation of a different amount";
const GRANT_DIFFERS = "The account already exists with a different grant";
const USAGE_DIFFERS = "The reservation was already settled with different usage";
const USAGE_UNKNOWN = "The reservation was settled before its usage was recorded";
const RESULT_NOT_VERIFIABLE = "The stored result cannot be verified";

const notVerifiable = () => new ConflictException(ERROR_CODES.E_UNVERIFIABLE, RESULT_NOT_VERIFIABLE);

// Whether stored text is exactly what a successful reserve answered
const isReserveAnswer = (value: unknown, requestId: string): value is ReserveView => {
    const answer = value as Record<string, unknown> | null;
    return (
        typeof answer === "object" &&
        answer !== null &&
        !Array.isArray(answer) &&
        answer.ok === true &&
        answer.request_id === requestId &&
        Number.isSafeInteger(answer.credits) &&
        (answer.credits as number) >= 0
    );
};

export class CreditService {
    private readonly creditRepo: CreditRepo;

    constructor(creditRepo: CreditRepo) {
        this.creditRepo = creditRepo;
    }

    init({ tenant_id, account_id, credits }: InitInput): CreditView {
        return this.inTransaction(() => {
            const existing = this.creditRepo.findGrant(tenant_id, account_id);
            if (!existing) {
                this.creditRepo.insertAccount(tenant_id, account_id, credits, GRANT_SOURCES.INIT);
            } else if (existing.granted !== credits) {
                throw new ConflictException(ERROR_CODES.E_CONFLICT, GRANT_DIFFERS);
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
            // What this command asks for. A stored result is a repeat of it only when the payloads are equal.
            const payload = JSON.stringify([OPERATIONS.RESERVE, request_id, amount]);
            const keyed = this.creditRepo.findResult(tenant_id, account_id, idempotency_key);
            if (keyed) {
                return this.replayReserveByKey(keyed, tenant_id, account_id, request_id, amount, payload);
            }
            const account = this.creditRepo.findAccount(tenant_id, account_id);
            if (!account) {
                throw new RejectedException(ERROR_CODES.E_NOT_FOUND);
            }
            const reservation = this.creditRepo.findReservation(tenant_id, account_id, request_id);
            if (reservation) {
                if (reservation.amount !== amount) {
                    throw new ConflictException(ERROR_CODES.E_CONFLICT, REQUEST_ID_USED_ELSEWHERE);
                }
                // The same request under a new key: answer as before, and let the new key answer the same
                const response = this.storedReserveResponse(tenant_id, account_id, request_id, payload);
                this.creditRepo.insertResult(
                    tenant_id,
                    account_id,
                    idempotency_key,
                    request_id,
                    payload,
                    JSON.stringify(response)
                );
                return response;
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

    settle(input: SettleInput): CreditView {
        const { tenant_id, account_id, request_id, idempotency_key, actual_usage } = input;
        return this.inTransaction(() => {
            const payload = JSON.stringify([OPERATIONS.SETTLE, request_id, actual_usage]);
            // Without a key there is nothing to look up: a null key never matches
            const keyed =
                idempotency_key === undefined
                    ? undefined
                    : this.creditRepo.findResult(tenant_id, account_id, idempotency_key);
            if (keyed) {
                if (keyed.payload !== payload) {
                    throw new ConflictException(ERROR_CODES.E_CONFLICT, KEY_USED_ELSEWHERE);
                }
                return JSON.parse(keyed.resultJson);
            }
            const reservation = this.creditRepo.findReservation(tenant_id, account_id, request_id);
            if (!reservation) {
                throw new RejectedException(ERROR_CODES.E_NOT_FOUND);
            }
            if (reservation.state === RESERVATION_STATES.SETTLED) {
                return this.replaySettlement(reservation, input, payload);
            }
            if (actual_usage > reservation.amount) {
                throw new BadRequestException("actual_usage must not be more than the reserved amount");
            }
            pause();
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
            const response: CreditView = { ok: true, credits: this.accountOf(tenant_id, account_id).available };
            this.creditRepo.insertResult(
                tenant_id,
                account_id,
                idempotency_key ?? null,
                request_id,
                payload,
                JSON.stringify(response)
            );
            return response;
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

    // A second settlement never charges: it either repeats the first, and answers as the first did, or is refused
    private replaySettlement(reservation: ReservationInterface, input: SettleInput, payload: string): CreditView {
        const { tenant_id, account_id, request_id, idempotency_key, actual_usage } = input;
        if (reservation.actualUsage === null) {
            throw new ConflictException(ERROR_CODES.E_UNVERIFIABLE, USAGE_UNKNOWN);
        }
        if (reservation.actualUsage !== actual_usage) {
            throw new ConflictException(ERROR_CODES.E_CONFLICT, USAGE_DIFFERS);
        }
        const stored = this.creditRepo
            .findResultsOf(tenant_id, account_id, request_id)
            .find((result) => result.payload === payload);
        if (!stored) {
            throw notVerifiable();
        }
        if (idempotency_key !== undefined) {
            this.creditRepo.insertResult(
                tenant_id,
                account_id,
                idempotency_key,
                request_id,
                payload,
                stored.resultJson
            );
        }
        return JSON.parse(stored.resultJson);
    }

    // A reserve whose key is already stored: a repeat if it is the same command, otherwise a conflict
    private replayReserveByKey(
        stored: ResultInterface,
        tenant: string,
        account: string,
        requestId: string,
        amount: number,
        payload: string
    ): ReserveView {
        if (stored.payload === payload) {
            return JSON.parse(stored.resultJson);
        }
        // A result of the old command line holds no payload. It is a repeat only for the reservation it belongs to.
        const reservation =
            stored.payload === null ? this.creditRepo.findReservation(tenant, account, stored.requestId) : undefined;
        if (!reservation || stored.requestId !== requestId || reservation.amount !== amount) {
            throw new ConflictException(ERROR_CODES.E_CONFLICT, KEY_USED_ELSEWHERE);
        }
        return this.legacyResponse(stored, requestId);
    }

    // The answer a reservation was first given, found by its request ID, for a repeat under a new key
    private storedReserveResponse(tenant: string, account: string, requestId: string, payload: string): ReserveView {
        const results = this.creditRepo.findResultsOf(tenant, account, requestId);
        const own = results.find((result) => result.payload === payload);
        if (own) {
            return JSON.parse(own.resultJson);
        }
        // Several old results for one reservation cannot all be the original, and none is not an answer
        const old = results.filter((result) => result.payload === null);
        const [only] = old;
        if (old.length !== 1 || !only) {
            throw notVerifiable();
        }
        return this.legacyResponse(only, requestId);
    }

    // The stored text is not trusted, so it is checked before it is returned
    private legacyResponse(stored: ResultInterface, requestId: string): ReserveView {
        let parsed: unknown;
        try {
            parsed = JSON.parse(stored.resultJson);
        } catch {
            throw notVerifiable();
        }
        if (!isReserveAnswer(parsed, requestId)) {
            throw notVerifiable();
        }
        // Only the fields a reserve answers: the stored text is not trusted to hold nothing else
        return { ok: true, request_id: parsed.request_id, credits: parsed.credits, legacy_unverified: true };
    }
}
