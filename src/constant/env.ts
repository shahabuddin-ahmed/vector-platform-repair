// Settings that make a command slow or break it on purpose, so tests can reach the cases that are hard to time
export const FAULT_SETTINGS = {
    DELAY_MS: "ASSESSMENT_DELAY_MS",
    FAIL_AT: "ASSESSMENT_FAIL_AT",
} as const;

export const FAULT_POINTS = {
    AFTER_ACCOUNT_UPDATE: "after-account-update",
    AFTER_RESULT_BEFORE_RESPONSE: "after-result-before-response",
} as const;
export type FAULT_POINTS = (typeof FAULT_POINTS)[keyof typeof FAULT_POINTS];
