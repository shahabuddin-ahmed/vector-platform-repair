export const SERVICE_NAME = "mysql-service-api";

export enum ServiceStatus {
    OK = "ok",
    DEGRADED = "degraded",
}

export enum DatabaseStatus {
    UP = "up",
    DOWN = "down",
}

export enum HealthMessages {
    HEALTHY = "Service is healthy",
    DEGRADED = "Service is degraded",
    DATABASE_CONNECTION_FAILED = "Could not connect to the database",
}

export interface HealthReport {
    service: string;
    status: ServiceStatus;
    database: DatabaseStatus;
}
