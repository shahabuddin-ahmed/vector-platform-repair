import { Transaction } from "sequelize";
import newSequelize from "../infra/sequelize";

// Every query inside fn must be given the transaction.
export const withTransaction = async <T>(fn: (transaction: Transaction) => Promise<T>): Promise<T> => {
    const transaction = await newSequelize().transaction();
    try {
        const response = await fn(transaction);
        await transaction.commit();
        return response;
    } catch (error) {
        // After a deadlock the transaction is already rolled back and a second rollback fails:
        // the first error is the one to report
        await transaction.rollback().catch(() => undefined);
        throw error;
    }
};
