import "dotenv/config";
import Joi from "joi";
import { Options } from "sequelize";
import { DEFAULT_PORT } from "../constant/api";
import { DATABASE_NAME_MAX_LENGTH, DATABASE_NAME_PATTERN, POOL_ACQUIRE_MS } from "../constant/database";
import { DATABASE_CHARSET, DATABASE_COLLATION, NodeEnv, TEST_DATABASE_SUFFIX } from "../constant/env";

interface AppConfig {
    NODE_ENV: NodeEnv;
    APPLICATION_SERVER_PORT: number;
    APP_FORCE_SHUTDOWN_SECOND: number;
}

interface DatabaseConfig {
    MYSQL_HOST: string;
    MYSQL_PORT: number;
    MYSQL_DATABASE: string;
    MYSQL_TEST_DATABASE: string;
    MYSQL_USER: string;
    MYSQL_PASSWORD: string;
}

interface ConnectionConfig {
    // Encrypts the connection; hosted databases usually require it
    MYSQL_SSL: boolean;
    // false only for a host whose certificate cannot be checked
    MYSQL_SSL_VERIFY: boolean;
}

interface SecurityConfig {
    WEB_ORIGIN: string[];
    RATE_LIMIT_PER_MINUTE: number;
    // How many proxies (load balancers) sit in front of the API; 0 when none
    TRUST_PROXY: number;
}

interface Config extends AppConfig {
    SEQUELIZE: DatabaseConfig;
    SEQUELIZEOPTIONS: Options;
    SECURITY: SecurityConfig;
}

interface Env extends AppConfig, DatabaseConfig, ConnectionConfig, SecurityConfig {
    // Hosting platforms set PORT; APPLICATION_SERVER_PORT wins when both are set
    PORT?: number;
}

const databaseName = Joi.string().pattern(DATABASE_NAME_PATTERN).max(DATABASE_NAME_MAX_LENGTH);

const envSchema = Joi.object<Env>({
    NODE_ENV: Joi.string()
        .valid(...Object.values(NodeEnv))
        .default(NodeEnv.DEVELOPMENT),
    APPLICATION_SERVER_PORT: Joi.number().port(),
    PORT: Joi.number().port(),
    APP_FORCE_SHUTDOWN_SECOND: Joi.number().integer().min(1).default(30),

    MYSQL_HOST: Joi.string().default("127.0.0.1"),
    MYSQL_PORT: Joi.number().port().default(3306),
    MYSQL_DATABASE: databaseName.default("boilerplate"),
    MYSQL_TEST_DATABASE: databaseName.default(
        Joi.ref("MYSQL_DATABASE", { adjust: (name: string) => `${name}${TEST_DATABASE_SUFFIX}` })
    ),
    MYSQL_USER: Joi.string().default("root"),
    MYSQL_PASSWORD: Joi.string()
        .allow("")
        .when("NODE_ENV", { is: NodeEnv.PRODUCTION, then: Joi.required(), otherwise: Joi.string().default("root") }),
    MYSQL_SSL: Joi.boolean().default(false),
    MYSQL_SSL_VERIFY: Joi.boolean().default(true),

    WEB_ORIGIN: Joi.string()
        .custom((value: string) =>
            value
                .split(",")
                .map((origin) => origin.trim())
                .filter(Boolean)
        )
        .default(["http://localhost:3001", "http://localhost:5173"]),
    RATE_LIMIT_PER_MINUTE: Joi.number().integer().min(1).max(100000).default(600),
    TRUST_PROXY: Joi.number().integer().min(0).default(0),
}).unknown(true);

const { value: env, error } = envSchema.validate(process.env, { abortEarly: false });

if (error) {
    throw new Error(`Invalid environment settings: ${error.details.map((detail) => detail.message).join("; ")}`);
}

const config: Config = {
    NODE_ENV: env.NODE_ENV,
    APPLICATION_SERVER_PORT: env.APPLICATION_SERVER_PORT ?? env.PORT ?? DEFAULT_PORT,
    APP_FORCE_SHUTDOWN_SECOND: env.APP_FORCE_SHUTDOWN_SECOND,
    SEQUELIZE: {
        MYSQL_HOST: env.MYSQL_HOST,
        MYSQL_PORT: env.MYSQL_PORT,
        // Tests always run on the _test database, so they never touch real data
        MYSQL_DATABASE: env.NODE_ENV === NodeEnv.TEST ? env.MYSQL_TEST_DATABASE : env.MYSQL_DATABASE,
        MYSQL_TEST_DATABASE: env.MYSQL_TEST_DATABASE,
        MYSQL_USER: env.MYSQL_USER,
        MYSQL_PASSWORD: env.MYSQL_PASSWORD,
    },
    SEQUELIZEOPTIONS: {
        host: env.MYSQL_HOST,
        port: env.MYSQL_PORT,
        dialect: "mysql",
        pool: { max: 20, min: 2, idle: 10000, acquire: POOL_ACQUIRE_MS },
        dialectOptions: env.MYSQL_SSL ? { ssl: { rejectUnauthorized: env.MYSQL_SSL_VERIFY } } : {},
        define: { timestamps: false, charset: DATABASE_CHARSET, collate: DATABASE_COLLATION },
        logging: false,
    },
    SECURITY: {
        WEB_ORIGIN: env.WEB_ORIGIN,
        RATE_LIMIT_PER_MINUTE: env.RATE_LIMIT_PER_MINUTE,
        TRUST_PROXY: env.TRUST_PROXY,
    },
};

export default config;
