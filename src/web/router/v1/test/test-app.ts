import { Express } from "express";
import { resetTestDatabase } from "../../../../infra/test/test-database";

// The app checks for pending migrations as soon as it is loaded, so the test database is prepared first
export const startTestApp = async (): Promise<Express> => {
    await resetTestDatabase();
    const { default: app, appReady } = await import("../../../../app");
    await appReady;
    return app;
};
