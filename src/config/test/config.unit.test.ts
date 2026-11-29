// The .env file must not fill in what a test leaves out
jest.mock("dotenv/config", () => ({}));

const PRODUCTION = {
    NODE_ENV: "production",
    MYSQL_PASSWORD: "a-database-password",
};

const originalEnv = process.env;

afterEach(() => {
    process.env = originalEnv;
});

// Reads the settings again, from exactly these environment variables
const load = async (settings: Record<string, string>) => {
    process.env = { ...settings };
    let config!: typeof import("../config").default;
    await jest.isolateModulesAsync(async () => {
        config = (await import("../config")).default;
    });
    return config;
};

describe("settings", () => {
    it("has safe defaults", async () => {
        const config = await load(PRODUCTION);

        expect(config.APPLICATION_SERVER_PORT).toBe(3000);
        expect(config.SEQUELIZE.MYSQL_DATABASE).toBe("boilerplate");
        expect(config.SEQUELIZEOPTIONS.dialectOptions).toEqual({});
        expect(config.SECURITY.TRUST_PROXY).toBe(0);
    });

    it("requires a database password in production", async () => {
        await expect(load({ NODE_ENV: "production" })).rejects.toThrow("MYSQL_PASSWORD");
    });

    it("takes the port from the hosting platform, unless its own port is set", async () => {
        expect((await load({ ...PRODUCTION, PORT: "8123" })).APPLICATION_SERVER_PORT).toBe(8123);
        const both = await load({ ...PRODUCTION, PORT: "8123", APPLICATION_SERVER_PORT: "9000" });
        expect(both.APPLICATION_SERVER_PORT).toBe(9000);
    });

    it("uses the _test database while testing", async () => {
        const config = await load({ NODE_ENV: "test", MYSQL_DATABASE: "shop" });

        expect(config.SEQUELIZE.MYSQL_DATABASE).toBe("shop_test");
    });

    it("refuses a database name that is not a plain name", async () => {
        await expect(load({ ...PRODUCTION, MYSQL_DATABASE: "shop`; DROP DATABASE x" })).rejects.toThrow(
            "MYSQL_DATABASE"
        );
    });

    it("encrypts the database connection when asked, checking the certificate unless told not to", async () => {
        const checked = await load({ ...PRODUCTION, MYSQL_SSL: "true" });
        const unchecked = await load({ ...PRODUCTION, MYSQL_SSL: "true", MYSQL_SSL_VERIFY: "false" });

        expect(checked.SEQUELIZEOPTIONS.dialectOptions).toEqual({ ssl: { rejectUnauthorized: true } });
        expect(unchecked.SEQUELIZEOPTIONS.dialectOptions).toEqual({ ssl: { rejectUnauthorized: false } });
    });

    it("reads a list of web origins", async () => {
        const config = await load({ ...PRODUCTION, WEB_ORIGIN: "https://a.example, https://b.example" });

        expect(config.SECURITY.WEB_ORIGIN).toEqual(["https://a.example", "https://b.example"]);
    });

    it("lists every problem at once", async () => {
        await expect(load({ ...PRODUCTION, MYSQL_PORT: "no", RATE_LIMIT_PER_MINUTE: "0" })).rejects.toThrow(
            /MYSQL_PORT.*RATE_LIMIT_PER_MINUTE/
        );
    });
});
