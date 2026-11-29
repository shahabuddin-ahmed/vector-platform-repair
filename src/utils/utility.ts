import { ERROR_CODES, errorMessages } from "../constant/error";

export const retrieveErrorMessage = (errorCode: ERROR_CODES): string => errorMessages[errorCode].message;

// "Contains" pattern for LIKE: a %, _ or \ typed by the user is searched as it is
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
