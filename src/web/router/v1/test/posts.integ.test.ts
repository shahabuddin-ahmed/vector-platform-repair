import { Express } from "express";
import request from "supertest";
import { API_PREFIX, REQUEST_ID_HEADER } from "../../../../constant/api";
import { ERROR_CODES } from "../../../../constant/error";
import { HttpStatus } from "../../../../constant/http";
import { POST_LIMITS } from "../../../../constant/post";
import newSequelize from "../../../../infra/sequelize";
import { resetTestDatabase } from "../../../../infra/test/test-database";
import { startTestApp } from "./test-app";

// Needs MySQL (docker compose up db -d)
const POSTS = `${API_PREFIX}/posts`;
const MISSING_ID = "00000000-0000-4000-8000-000000000000";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let app: Express;

const createPost = async (fields: object = {}) => {
    const res = await request(app)
        .post(POSTS)
        .send({ title: "Hello", content: "World", ...fields })
        .expect(HttpStatus.CREATED);
    return res.body.response;
};

const titlesOf = async (query: object): Promise<string[]> => {
    const res = await request(app).get(POSTS).query(query).expect(HttpStatus.OK);
    return res.body.response.data.map((post: any) => post.title);
};

beforeAll(async () => {
    app = await startTestApp();
});

beforeEach(async () => {
    await resetTestDatabase();
});

afterAll(async () => {
    await newSequelize().close();
});

describe("POST /posts", () => {
    it("creates a post, shows its public id and never the internal one", async () => {
        const res = await request(app)
            .post(POSTS)
            .send({ title: "  First  ", content: "Body", author: "Rahim", tags: ["node"], published: true });

        expect(res.status).toBe(HttpStatus.CREATED);
        expect(res.body).toMatchObject({ code: "SUCCESS", message: "Success", errors: [] });
        expect(res.body.response).toEqual({
            id: expect.stringMatching(UUID_PATTERN),
            title: "First",
            content: "Body",
            author: "Rahim",
            tags: ["node"],
            published: true,
            createdAt: expect.any(String),
            updatedAt: expect.any(String),
        });
    });

    it("fills in the defaults", async () => {
        expect(await createPost()).toMatchObject({ author: "anonymous", tags: [], published: false });
    });

    it("keeps emoji, Bangla text and leading spaces as they are", async () => {
        const created = await createPost({ title: "বাংলা 🚀", content: "    indented code", tags: ["ট্যাগ"] });

        const res = await request(app).get(`${POSTS}/${created.id}`).expect(HttpStatus.OK);

        expect(res.body.response).toMatchObject({ title: "বাংলা 🚀", content: "    indented code", tags: ["ট্যাগ"] });
    });

    it("accepts the longest values the columns hold", async () => {
        await createPost({
            title: "t".repeat(POST_LIMITS.TITLE_MAX),
            content: "ক".repeat(POST_LIMITS.CONTENT_MAX),
            author: "a".repeat(POST_LIMITS.AUTHOR_MAX),
        });
    });

    it.each([
        ["no title", { content: "Body" }],
        ["a blank title", { title: "   ", content: "Body" }],
        ["a blank content", { title: "Title", content: "  \n " }],
        ["a title that is too long", { title: "t".repeat(POST_LIMITS.TITLE_MAX + 1), content: "Body" }],
        ["a content that is too long", { title: "Title", content: "c".repeat(POST_LIMITS.CONTENT_MAX + 1) }],
        ["the same tag twice", { title: "Title", content: "Body", tags: ["a", "a"] }],
        ["a field the client may not set", { title: "Title", content: "Body", createdAt: "2020-01-01T00:00:00Z" }],
        ["an id of its own", { title: "Title", content: "Body", id: 7 }],
        ["a list instead of an object", [{ title: "Title", content: "Body" }]],
    ])("rejects %s", async (_case, body) => {
        const res = await request(app).post(POSTS).send(body);

        expect(res.status).toBe(HttpStatus.BAD_REQUEST);
        expect(res.body.code).toBe(ERROR_CODES.E_INVALID_DATA);
        expect(res.body.errors.length).toBeGreaterThan(0);
        expect(await titlesOf({})).toEqual([]);
    });

    it("rejects a request without a body", async () => {
        const res = await request(app).post(POSTS);

        expect(res.status).toBe(HttpStatus.BAD_REQUEST);
        expect(res.body.errors).toEqual(['"title" is required', '"content" is required']);
        expect(await titlesOf({})).toEqual([]);
    });

    it("rejects a body that is not sent as JSON", async () => {
        const res = await request(app).post(POSTS).type("form").send({ title: "Title", content: "Body" });

        expect(res.status).toBe(HttpStatus.BAD_REQUEST);
        expect(await titlesOf({})).toEqual([]);
    });

    it("rejects broken JSON", async () => {
        const res = await request(app).post(POSTS).set("Content-Type", "application/json").send('{"title":');

        expect(res.status).toBe(HttpStatus.BAD_REQUEST);
        expect(res.body.code).toBe(ERROR_CODES.E_INVALID_DATA);
    });

    it("rejects a body that is too large", async () => {
        const res = await request(app)
            .post(POSTS)
            .send({ title: "Title", content: "c".repeat(200_000) });

        expect(res.status).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
        expect(res.body.code).toBe(ERROR_CODES.E_PAYLOAD_TOO_LARGE);
    });
});

describe("GET /posts", () => {
    it("lists the newest first, one page at a time", async () => {
        for (const title of ["one", "two", "three"]) {
            await createPost({ title });
        }

        const res = await request(app).get(POSTS).query({ offset: 1, limit: 1 }).expect(HttpStatus.OK);

        expect(res.body.response).toMatchObject({ offset: 1, limit: 1, total: 3 });
        expect(res.body.response.data.map((post: any) => post.title)).toEqual(["two"]);
        expect(await titlesOf({})).toEqual(["three", "two", "one"]);
    });

    it("searches the title and the author, whatever the case", async () => {
        await createPost({ title: "MySQL tips" });
        await createPost({ title: "Other", author: "mysql fan" });
        await createPost({ title: "Unrelated" });

        expect(await titlesOf({ search: "mysql" })).toEqual(["Other", "MySQL tips"]);
        expect(await titlesOf({ search: "" })).toHaveLength(3);
    });

    it.each(["%", "_", "\\"])("searches for %s as ordinary text", async (character) => {
        await createPost({ title: `has ${character} inside` });
        await createPost({ title: "plain" });

        expect(await titlesOf({ search: character })).toEqual([`has ${character} inside`]);
    });

    it("filters by published, together with a search", async () => {
        await createPost({ title: "draft note" });
        await createPost({ title: "live note", published: true });
        await createPost({ title: "live other", published: true });

        expect(await titlesOf({ published: "false" })).toEqual(["draft note"]);
        expect(await titlesOf({ published: "true", search: "note" })).toEqual(["live note"]);
    });

    it.each([{ limit: 101 }, { limit: 0 }, { offset: -1 }, { published: "maybe" }, { sort: "title" }])(
        "rejects the query %o",
        async (query) => {
            await request(app).get(POSTS).query(query).expect(HttpStatus.BAD_REQUEST);
        }
    );
});

describe("GET /posts/:id", () => {
    it("returns one post", async () => {
        const created = await createPost();

        const res = await request(app).get(`${POSTS}/${created.id}`).expect(HttpStatus.OK);

        expect(res.body.response).toEqual(created);
    });

    it("answers 404 for an unknown id", async () => {
        const res = await request(app).get(`${POSTS}/${MISSING_ID}`).expect(HttpStatus.NOT_FOUND);

        expect(res.body.code).toBe(ERROR_CODES.E_POST_NOT_FOUND);
    });

    it("does not accept the internal number id", async () => {
        await request(app).get(`${POSTS}/1`).expect(HttpStatus.BAD_REQUEST);
    });
});

describe("PATCH /posts/:id", () => {
    it("changes only the fields that were sent", async () => {
        const created = await createPost({ tags: ["keep"], author: "Karim" });

        const res = await request(app)
            .patch(`${POSTS}/${created.id}`)
            .send({ title: "Changed", published: true })
            .expect(HttpStatus.OK);

        expect(res.body.response).toMatchObject({
            id: created.id,
            title: "Changed",
            content: "World",
            author: "Karim",
            tags: ["keep"],
            published: true,
            createdAt: created.createdAt,
        });
        expect(Date.parse(res.body.response.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
        const saved = await request(app).get(`${POSTS}/${created.id}`);
        expect(saved.body.response).toEqual(res.body.response);
    });

    it("saves new tags", async () => {
        const created = await createPost({ tags: ["old"] });

        await request(app)
            .patch(`${POSTS}/${created.id}`)
            .send({ tags: ["new", "newer"] })
            .expect(HttpStatus.OK);

        const saved = await request(app).get(`${POSTS}/${created.id}`);
        expect(saved.body.response.tags).toEqual(["new", "newer"]);
    });

    it("sets fields back to their default values", async () => {
        const created = await createPost({ author: "Karim", tags: ["old"], published: true });
        const defaults = { author: "anonymous", tags: [], published: false };

        const res = await request(app).patch(`${POSTS}/${created.id}`).send(defaults).expect(HttpStatus.OK);

        expect(res.body.response).toMatchObject(defaults);
    });

    it("changes and deletes that post only", async () => {
        const other = await createPost({ title: "other" });
        const target = await createPost({ title: "target" });

        await request(app).patch(`${POSTS}/${target.id}`).send({ title: "changed" }).expect(HttpStatus.OK);
        expect(await titlesOf({})).toEqual(["changed", "other"]);

        await request(app).delete(`${POSTS}/${target.id}`).expect(HttpStatus.OK);
        const saved = await request(app).get(`${POSTS}/${other.id}`);
        expect(saved.body.response).toEqual(other);
    });

    it.each([{}, { createdAt: "2020-01-01T00:00:00Z" }, { title: "" }])("rejects the change %o", async (body) => {
        const created = await createPost();

        await request(app).patch(`${POSTS}/${created.id}`).send(body).expect(HttpStatus.BAD_REQUEST);
    });

    it("rejects a change without a body", async () => {
        const created = await createPost();

        await request(app).patch(`${POSTS}/${created.id}`).expect(HttpStatus.BAD_REQUEST);
    });

    it("answers 404 for an unknown id", async () => {
        await request(app).patch(`${POSTS}/${MISSING_ID}`).send({ title: "x" }).expect(HttpStatus.NOT_FOUND);
    });
});

describe("DELETE /posts/:id", () => {
    it("deletes the post, once", async () => {
        const created = await createPost();

        const res = await request(app).delete(`${POSTS}/${created.id}`).expect(HttpStatus.OK);

        expect(res.body.response).toEqual({ deleted: true });
        await request(app).get(`${POSTS}/${created.id}`).expect(HttpStatus.NOT_FOUND);
        await request(app).delete(`${POSTS}/${created.id}`).expect(HttpStatus.NOT_FOUND);
    });
});

describe("the API as a whole", () => {
    it("is healthy when the database answers", async () => {
        const res = await request(app).get(`${API_PREFIX}/health`).expect(HttpStatus.OK);

        expect(res.body.response).toMatchObject({ status: "ok", database: "up" });
    });

    it("answers 404 in its own format for an unknown endpoint", async () => {
        const res = await request(app).get(`${API_PREFIX}/nothing`).expect(HttpStatus.NOT_FOUND);

        expect(res.body).toMatchObject({
            code: ERROR_CODES.E_PAGE_NOT_FOUND,
            response: null,
            errors: [`Cannot GET ${API_PREFIX}/nothing`],
        });
    });

    it("sends security headers and a request id, keeping a safe one from the caller", async () => {
        const res = await request(app).get(`${API_PREFIX}/health`).set(REQUEST_ID_HEADER, "caller-request-1");

        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["x-powered-by"]).toBeUndefined();
        expect(res.headers[REQUEST_ID_HEADER.toLowerCase()]).toBe("caller-request-1");
    });

    it("lets only the listed web origins call it from a browser", async () => {
        const allowed = await request(app).get(`${API_PREFIX}/health`).set("Origin", "http://localhost:3001");
        const other = await request(app).get(`${API_PREFIX}/health`).set("Origin", "http://evil.example");

        expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3001");
        expect(other.headers["access-control-allow-origin"]).toBeUndefined();
    });
});
