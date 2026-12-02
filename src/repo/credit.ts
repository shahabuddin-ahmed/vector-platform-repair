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
}

export interface ResultInterface {
    opKey: string;
    resultJson: string;
}

export class CreditRepo {
    findAccount(tenant: string, account: string): AccountInterface | undefined {
        return getDatabase()
            .prepare("SELECT tenant, account, available, reserved, spent FROM accounts WHERE tenant=? AND account=?")
            .get(tenant, account) as AccountInterface | undefined;
    }

    insertAccount(tenant: string, account: string, credits: number) {
        return getDatabase().prepare("INSERT INTO accounts VALUES(?,?,?,?,?)").run(tenant, account, credits, 0, 0);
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

    findReservation(requestId: string): ReservationInterface | undefined {
        return getDatabase()
            .prepare(
                "SELECT request_id AS requestId, tenant, account, amount, state FROM reservations WHERE request_id=?"
            )
            .get(requestId) as ReservationInterface | undefined;
    }

    insertReservation(requestId: string, tenant: string, account: string, amount: number, state: string) {
        return getDatabase()
            .prepare("INSERT INTO reservations VALUES(?,?,?,?,?)")
            .run(requestId, tenant, account, amount, state);
    }

    updateReservationState(requestId: string, state: string) {
        return getDatabase().prepare("UPDATE reservations SET state=? WHERE request_id=?").run(state, requestId);
    }

    findResult(opKey: string): ResultInterface | undefined {
        return getDatabase()
            .prepare("SELECT op_key AS opKey, result_json AS resultJson FROM results WHERE op_key=?")
            .get(opKey) as ResultInterface | undefined;
    }

    insertResult(opKey: string, resultJson: string) {
        return getDatabase().prepare("INSERT INTO results VALUES(?,?)").run(opKey, resultJson);
    }
}
