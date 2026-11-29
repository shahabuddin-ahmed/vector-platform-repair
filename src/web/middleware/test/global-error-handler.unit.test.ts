import express from "express";
import request from "supertest";
import { ERROR_CODES, errorMessages } from "../../../constant/error";
import { HttpStatus } from "../../../constant/http";
import { NotFoundException } from "../../exception/not-found-exception";
import { globalErrorHandler } from "../global-error-handler";

const SECRET = "row value that must not leak";

const answerTo = async (error: unknown) => {
    const app = express();
    app.get("/", async () => {
        throw error;
    });
    app.use(globalErrorHandler);
    return request(app).get("/");
};

const databaseError = (name: string, code?: string) =>
    Object.assign(new Error(SECRET), { name, parent: code ? { code } : undefined });

describe("globalErrorHandler", () => {
    it("answers with the status and code of our own exceptions", async () => {
        const res = await answerTo(new NotFoundException(ERROR_CODES.E_POST_NOT_FOUND));

        expect(res.status).toBe(HttpStatus.NOT_FOUND);
        expect(res.body).toEqual({
            code: ERROR_CODES.E_POST_NOT_FOUND,
            message: errorMessages.E_POST_NOT_FOUND.message,
            response: null,
            errors: [errorMessages.E_POST_NOT_FOUND.message],
        });
    });

    it.each([
        ["SequelizeUniqueConstraintError", undefined, HttpStatus.CONFLICT, ERROR_CODES.E_CONFLICT],
        [
            "SequelizeDatabaseError",
            "ER_LOCK_WAIT_TIMEOUT",
            HttpStatus.SERVICE_UNAVAILABLE,
            ERROR_CODES.E_SERVICE_UNAVAILABLE,
        ],
        [
            "SequelizeDatabaseError",
            "ER_LOCK_DEADLOCK",
            HttpStatus.SERVICE_UNAVAILABLE,
            ERROR_CODES.E_SERVICE_UNAVAILABLE,
        ],
        ["SequelizeDatabaseError", "ER_PARSE_ERROR", HttpStatus.INTERNAL_SERVER_ERROR, "E_INTERNAL_SERVER_ERROR"],
    ])("answers %s %s without the database's own text", async (name, mysqlCode, status, code) => {
        const res = await answerTo(databaseError(name, mysqlCode));

        expect(res.status).toBe(status);
        expect(res.body.code).toBe(code);
        expect(res.text).not.toContain(SECRET);
    });

    it.each([
        "SequelizeConnectionAcquireTimeoutError",
        "SequelizeConnectionError",
        "SequelizeConnectionRefusedError",
        "SequelizeConnectionTimedOutError",
        "SequelizeHostNotFoundError",
        "SequelizeHostNotReachableError",
    ])("asks the client to try again after %s", async (name) => {
        const res = await answerTo(databaseError(name));

        expect(res.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
        expect(res.body.code).toBe(ERROR_CODES.E_SERVICE_UNAVAILABLE);
        expect(res.text).not.toContain(SECRET);
    });

    it("hides the message of an unexpected error", async () => {
        const res = await answerTo(new Error(SECRET));

        expect(res.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
        expect(res.body.message).toBe(errorMessages.E_INTERNAL_SERVER_ERROR.message);
        expect(res.text).not.toContain(SECRET);
    });
});
