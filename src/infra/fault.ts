import { FAULT_SETTINGS, type FAULT_POINTS } from "../constant/env.ts";

export const isFaultAt = (point: FAULT_POINTS): boolean => process.env[FAULT_SETTINGS.FAIL_AT] === point;

export const injectFailure = (point: FAULT_POINTS): void => {
    if (isFaultAt(point)) {
        throw new Error(`INJECTED_FAILURE:${point}`);
    }
};

// Holds the process for ASSESSMENT_DELAY_MS, so a test can make two commands overlap
export const pause = (): void => {
    const delayMs = Number(process.env[FAULT_SETTINGS.DELAY_MS] || 0);
    if (delayMs > 0) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
};
