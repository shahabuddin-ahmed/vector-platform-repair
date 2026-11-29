import { ERROR_CODES, errorMessages } from "../../constant/error";
import { containsPattern, retrieveErrorMessage } from "../utility";

describe("retrieveErrorMessage", () => {
    it("has a message for every error code", () => {
        for (const code of Object.values(ERROR_CODES)) {
            expect(retrieveErrorMessage(code)).toBe(errorMessages[code].message);
        }
    });
});

describe("containsPattern", () => {
    it("surrounds the text with wildcards", () => {
        expect(containsPattern("tea")).toBe("%tea%");
    });

    it("escapes the characters LIKE treats specially", () => {
        expect(containsPattern("50%_\\")).toBe("%50\\%\\_\\\\%");
    });
});
