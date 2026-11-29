// Database names go into CREATE DATABASE, so only plain names are allowed
export const DATABASE_NAME_PATTERN = /^[A-Za-z0-9_]+$/;
export const DATABASE_NAME_MAX_LENGTH = 64;

export const PUBLIC_ID_LENGTH = 36;

// MySQL error codes for a query that was cut off and can safely be sent again
export const MYSQL_RETRYABLE_CODES = ["ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK", "ER_QUERY_TIMEOUT"];

// How long a request waits for a free connection before it is told to try again
export const POOL_ACQUIRE_MS = 15_000;
