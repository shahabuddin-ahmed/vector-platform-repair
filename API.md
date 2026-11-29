# API

Base URL: `http://localhost:3000/api/v1`. `:id` is the UUID the API returned.

| Method   | Path                | Does                     |
| -------- | ------------------- | ------------------------ |
| `GET`    | `/api/v1/health`    | API and database status  |
| `POST`   | `/api/v1/posts`     | Create a post            |
| `GET`    | `/api/v1/posts`     | List posts, newest first |
| `GET`    | `/api/v1/posts/:id` | One post                 |
| `PATCH`  | `/api/v1/posts/:id` | Change some fields       |
| `DELETE` | `/api/v1/posts/:id` | Delete a post            |

## Post fields

| Field       | Type    | Rules                                          |
| ----------- | ------- | ---------------------------------------------- |
| `title`     | text    | Required, up to 150 characters                 |
| `content`   | text    | Required, up to 16,000 characters              |
| `author`    | text    | Up to 100 characters, default `anonymous`      |
| `tags`      | list    | Up to 10 different tags of up to 30 characters |
| `published` | boolean | Default `false`                                |

`id`, `createdAt` and `updatedAt` are set by the server. A field that is not listed here is rejected.

## List options

`GET /api/v1/posts?search=mysql&published=true&offset=0&limit=25`

`search` looks in the title and the author. `limit` is 1 to 100 (default 25).

## Example

```bash
curl -X POST http://localhost:3000/api/v1/posts -H "Content-Type: application/json" -d '{"title":"Hello","content":"First post","tags":["node"]}'
```

```json
{
    "code": "SUCCESS",
    "message": "Success",
    "response": {
        "id": "3f6c1a52-8d0e-4b7a-9a43-2c1f5e9b7d10",
        "title": "Hello",
        "content": "First post",
        "author": "anonymous",
        "tags": ["node"],
        "published": false,
        "createdAt": "2026-11-29T10:00:00.000Z",
        "updatedAt": "2026-11-29T10:00:00.000Z"
    },
    "errors": []
}
```

A list answers with `response: { data, offset, limit, total }`. An error answers with the same four fields, an error
`code` such as `E_POST_NOT_FOUND`, and `response: null`.

| Status | When                                       |
| ------ | ------------------------------------------ |
| 400    | Invalid input or broken JSON               |
| 404    | Unknown post or endpoint                   |
| 409    | Clash with existing data (a unique column) |
| 413    | Body over 100 KB                           |
| 429    | Too many requests                          |
| 503    | Database busy or unreachable               |
| 500    | Anything unexpected (details only in logs) |
