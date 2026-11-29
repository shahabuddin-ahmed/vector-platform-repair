# AGENTS.md · mysql

Rules for people and AI agents working in `mysql/`.

## Structure

Requests go **router → controller → service → repo → model**. Keep each layer to its job.

| Layer                | Does                                                                               | Never                                      |
| -------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------ |
| `src/web/router`     | Routes and middleware                                                              | Logic                                      |
| `src/web/controller` | Joi checks with `validateRequest`, `resolveId`, one service action, `sendResponse` | Database calls                             |
| `src/service`        | Business logic, transactions, what the client sees                                 | Express objects (`req`, `res`)             |
| `src/repo`           | One database call per method, returning its result as it is                        | Checks, mapping, business rules, try/catch |
| `src/model`          | Record interface and Sequelize table definition                                    | Logic                                      |
| `src/constant`       | Enums, limits, error codes, messages                                               | Magic numbers or strings anywhere else     |
| `src/infra`          | Database connection, migrations, seeders, logger                                   | Business rules                             |

`repo/transaction.ts` is the one repository file with try/catch: it commits or rolls back.

-   Errors: throw the exceptions in `src/web/exception` with a code from `ERROR_CODES`. Use try/catch only when the
    error leads to another action (a fallback, a retry), never just to log it.
-   Express passes an error thrown in an `async` handler to the error handler, so routes need no wrapper.
-   Validation is strict: a field the Joi schema does not list is rejected.
-   A new setting goes in `src/config/config.ts` (checked with Joi at start-up), `.env.example` and the README.

## Ids

-   The integer `id` is internal. It is never sent to a client and never accepted from one.
-   A record the API shows has `public_id` (UUID), set by the service with `randomUUID()`. In JSON it is `id`.
-   Routes take the UUID. The controller turns it into the number id with the service's `resolveId`.
-   A service never returns a record as it is: it maps it to a view type, field by field.

## Models

-   One file per table: `XInterface`, a class with `public` fields, `X.init(...)` and a default export.
-   Declare `createdAt` and `updatedAt` as `DataTypes.DATE(3)`, or the milliseconds are lost.
-   `public` fields work because TypeScript compiles to ES6. With a target of ES2022 or higher, set
    `useDefineForClassFields` to `false`, or the fields hide the column values.

## Database

-   Tables come from migrations in `src/infra/migrations` (raw SQL), never from `sequelize.sync()`.
-   **Never edit a migration that has already run.** Add a new file named `YYYYMMDDHHMMSS-what-it-does.ts` with both
    `up` and `down`.
-   MySQL commits every table change on its own, so one migration changes one table.
-   Columns are `snake_case` in the database; models use `underscored: true`, so code uses camelCase.
-   Simple one-table records use a model. Joins and writes that must be safe under concurrency use SQL in the
    repository, with every value passed through `replacements`.
-   Inside a transaction every query takes that transaction.
-   Rules that must always hold belong in the database as `CHECK` and `UNIQUE` constraints, as well as in the code.
-   Do not run migrations on a shared database without approval. Tests use a database whose name ends with `_test`.

## Safety

-   Never print, log or commit a password or another secret. `.env` stays out of git and out of images.
-   Logs hold ids, codes, paths and timings: never request bodies, query strings or database error messages.

## Tests

| Command           | What                                                      |
| ----------------- | --------------------------------------------------------- |
| `yarn lint`       | Type check + ESLint (run after every change)              |
| `yarn test-unit`  | Unit tests, no database                                   |
| `yarn test-integ` | Integration tests; need MySQL (`docker compose up db -d`) |

-   Tests live next to the code in `test/` folders: `*.unit.test.ts` and `*.integ.test.ts`.
-   Integration tests share one database, so they run with `--runInBand` (the scripts already do).

## Style

Prettier: 4 spaces, double quotes, 120 columns. Format only the files you change (`npx prettier --write <file>`).
