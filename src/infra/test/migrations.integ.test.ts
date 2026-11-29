import { randomUUID } from "crypto";
import { QueryTypes } from "sequelize";
import { newPostRepo } from "../../repo/post";
import { withTransaction } from "../../repo/transaction";
import Post from "../../model/post";
import { initializeDBConnection } from "../db";
import { newMigrator } from "../migrator";
import newSequelize from "../sequelize";
import { resetTestDatabase } from "./test-database";

// Needs MySQL (docker compose up db -d)
const sequelize = newSequelize();

const newPost = () => ({
    publicId: randomUUID(),
    title: "Title",
    content: "Content",
    author: "Author",
    tags: [],
    published: false,
});

const tables = async (): Promise<string[]> => {
    const rows = await sequelize.query<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
        { type: QueryTypes.SELECT }
    );
    return rows.map((row) => row.name);
};

beforeEach(async () => {
    await resetTestDatabase();
});

afterAll(async () => {
    await sequelize.close();
});

describe("migrations", () => {
    it("can be undone and applied again", async () => {
        const migrator = newMigrator(sequelize);

        await migrator.down({ to: 0 });
        expect(await tables()).not.toContain("posts");

        await migrator.up();
        expect(await tables()).toContain("posts");
        expect(await migrator.pending()).toEqual([]);
    });

    it("stops the app while a migration is pending", async () => {
        const migrator = newMigrator(sequelize);
        const exit = jest.spyOn(process, "exit").mockImplementation((() => undefined) as never);
        const errorLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
        await migrator.down();
        try {
            await initializeDBConnection();

            expect(exit).toHaveBeenCalledWith(1);
            expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("pending migrations"));
        } finally {
            await migrator.up();
            exit.mockRestore();
            errorLog.mockRestore();
        }
    });
});

describe("posts table", () => {
    it("refuses a blank title, even without the API", async () => {
        await expect(Post.create({ ...newPost(), title: "   " })).rejects.toMatchObject({
            parent: { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
        });
    });

    it("fills in the defaults for a row written with SQL", async () => {
        await sequelize.query("INSERT INTO posts (public_id, title, content) VALUES (UUID(), 'SQL', 'Row')");

        const post = await Post.findOne({ where: { title: "SQL" } });

        expect(post?.toJSON()).toMatchObject({ author: "anonymous", tags: [], published: false });
    });
});

describe("withTransaction", () => {
    it("keeps the changes when the work succeeds", async () => {
        await withTransaction(async (transaction) => {
            await Post.create(newPost(), { transaction });
        });

        expect(await Post.count()).toBe(1);
    });

    it("undoes the changes and passes the error on when the work fails", async () => {
        const work = withTransaction(async (transaction) => {
            await Post.create(newPost(), { transaction });
            throw new Error("stop here");
        });

        await expect(work).rejects.toThrow("stop here");
        expect(await Post.count()).toBe(0);
    });

    it("reports a deadlock as the deadlock, not as a failed rollback", async () => {
        const repo = await newPostRepo();
        const first = (await repo.create(newPost())).id as number;
        const second = (await repo.create(newPost())).id as number;
        // Two transactions lock one row each, then ask for the other's row
        let waiting = 0;
        let bothLocked: () => void;
        const gate = new Promise<void>((resolve) => (bothLocked = resolve));
        const lockBoth = (a: number, b: number) =>
            withTransaction(async (transaction) => {
                await Post.findByPk(a, { transaction, lock: transaction.LOCK.UPDATE });
                if (++waiting === 2) bothLocked();
                await gate;
                await Post.findByPk(b, { transaction, lock: transaction.LOCK.UPDATE });
            });

        const results = await Promise.allSettled([lockBoth(first, second), lockBoth(second, first)]);

        const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
        expect(failed).toHaveLength(1);
        expect(failed[0].reason).toMatchObject({ parent: { code: "ER_LOCK_DEADLOCK" } });
    });
});
