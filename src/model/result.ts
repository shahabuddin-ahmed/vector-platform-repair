export interface ResultInterface {
    // Null for a settlement sent without a key, and for an old result stored for a null key
    opKey: string | null;
    requestId: string;
    // What the command was, to tell a replay from a different command that reuses the key. Null for old results.
    payload: string | null;
    resultJson: string;
}
