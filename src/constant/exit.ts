export const EXIT_STATUS = {
    // Also the status of a command the service refused, such as NOT_FOUND: the answer is in the JSON
    SUCCEEDED: 0,
    // The command could not be read or the database could not be opened
    NOT_STARTED: 1,
    FAILED: 2,
    // The command succeeded and was saved, but its response was never sent
    RESPONSE_LOST: 86,
} as const;
