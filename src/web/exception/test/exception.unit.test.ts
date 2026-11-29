import { ERROR_CODES, errorMessages } from "../../../constant/error";
import { HttpStatus } from "../../../constant/http";
import { BadRequestException } from "../bad-request-exception";
import { HttpException } from "../http-exception";
import { NotFoundException } from "../not-found-exception";

describe.each([
    [BadRequestException, HttpStatus.BAD_REQUEST],
    [NotFoundException, HttpStatus.NOT_FOUND],
])("%p", (Exception, status) => {
    it("uses the message of its code", () => {
        const err = new Exception(ERROR_CODES.E_INVALID_DATA);

        expect(err).toBeInstanceOf(HttpException);
        expect(err.message).toBe(errorMessages.E_INVALID_DATA.message);
        expect(err).toMatchObject({ statusCode: status, code: ERROR_CODES.E_INVALID_DATA });
    });

    it("prefers a custom message and keeps the details", () => {
        const err = new Exception(ERROR_CODES.E_INVALID_DATA, "Custom text", ["title is required"]);

        expect(err.message).toBe("Custom text");
        expect(err).toMatchObject({ errors: ["title is required"] });
    });
});
