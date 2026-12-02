import { getDatabase } from "../infra/db.ts";

export interface AccountInterface {
    tenant: string;
    account: string;
    available: number;
    reserved: number;
    spent: number;
}

export interface ReservationInterface {
    requestId: string;
    tenant: string;
    account: string;
    amount: number;
    state: string;
    // Null until the reservation is settled, and for reservations settled before usage was recorded
    actualUsage: number | null;
}

export interface ResultInterface {
    // Null for a settlement sent without a key, and for an old result stored for a null key
    opKey: string | null;
    requestId: string;
    // What the command was, to tell a replay from a different command that reuses the key. Null for old results.
    payload: string | null;
    resultJson: string;
}

export class CreditRepo {
    findAccount(tenant: string, account: string): AccountInterface | undefined {
        return getDatabase()
            .prepare("SELECT tenant, account, available, reserved, spent FROM accounts WHERE tenant=? AND account=?")
            .get(tenant, account) as AccountInterface | undefined;
    }

    // Only the upgraded layout has a grant, so the old-layout reads of `balance` must not ask for it
    findGrant(tenant: string, account: string): { granted: number } | undefined {
        return getDatabase()
            .prepare("SELECT granted FROM accounts WHERE tenant=? AND account=?")
            .get(tenant, account) as { granted: number } | undefined;
    }

    insertAccount(tenant: string, account: string, credits: number, grantSource: string) {
        return getDatabase()
            .prepare(
                "INSERT INTO accounts(tenant, account, available, reserved, spent, granted, grant_source) VALUES(?,?,?,0,0,?,?)"
            )
            .run(tenant, account, credits, credits, grantSource);
    }

    reserveFunds(tenant: string, account: string, amount: number) {
        return getDatabase()
            .prepare("UPDATE accounts SET available=available-?,reserved=reserved+? WHERE tenant=? AND account=?")
            .run(amount, amount, tenant, account);
    }

    settleFunds(tenant: string, account: string, returned: number, released: number, spent: number) {
        return getDatabase()
            .prepare(
                "UPDATE accounts SET available=available+?,reserved=reserved-?,spent=spent+? WHERE tenant=? AND account=?"
            )
            .run(returned, released, spent, tenant, account);
    }

    findReservation(tenant: string, account: string, requestId: string): ReservationInterface | undefined {
        return getDatabase()
            .prepare(
                "SELECT request_id AS requestId, tenant, account, amount, state, actual_usage AS actualUsage FROM reservations WHERE tenant=? AND account=? AND request_id=?"
            )
            .get(tenant, account, requestId) as ReservationInterface | undefined;
    }

    insertReservation(requestId: string, tenant: string, account: string, amount: number, state: string) {
        return getDatabase()
            .prepare("INSERT INTO reservations(request_id, tenant, account, amount, state) VALUES(?,?,?,?,?)")
            .run(requestId, tenant, account, amount, state);
    }

    settleReservation(tenant: string, account: string, requestId: string, state: string, actualUsage: number) {
        return getDatabase()
            .prepare("UPDATE reservations SET state=?, actual_usage=? WHERE tenant=? AND account=? AND request_id=?")
            .run(state, actualUsage, tenant, account, requestId);
    }

    findResult(tenant: string, account: string, opKey: string): ResultInterface | undefined {
        return getDatabase()
            .prepare(
                "SELECT op_key AS opKey, request_id AS requestId, payload, result_json AS resultJson FROM results WHERE tenant=? AND account=? AND op_key=?"
            )
            .get(tenant, account, opKey) as ResultInterface | undefined;
    }

    // Every result stored for one reservation, oldest first
    findResultsOf(tenant: string, account: string, requestId: string): ResultInterface[] {
        return getDatabase()
            .prepare(
                "SELECT op_key AS opKey, request_id AS requestId, payload, result_json AS resultJson FROM results WHERE tenant=? AND account=? AND request_id=? ORDER BY rowid"
            )
            .all(tenant, account, requestId) as unknown as ResultInterface[];
    }

    insertResult(
        tenant: string,
        account: string,
        opKey: string | null,
        requestId: string,
        payload: string,
        resultJson: string
    ) {
        return getDatabase()
            .prepare(
                "INSERT INTO results(tenant, account, op_key, request_id, payload, result_json) VALUES(?,?,?,?,?,?)"
            )
            .run(tenant, account, opKey, requestId, payload, resultJson);
    }
}
