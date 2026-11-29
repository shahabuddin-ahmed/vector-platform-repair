import express from "express";
import config from "./config/config";
import { API_PREFIX, JSON_BODY_LIMIT } from "./constant/api";
import { initializeDBConnection } from "./infra/db";
import { newPostRepo } from "./repo/post";
import { newPostService } from "./service/post";
import { newPostV1Controller } from "./web/controller/v1/post";
import { globalErrorHandler } from "./web/middleware/global-error-handler";
import { newRateLimit } from "./web/middleware/rate-limit";
import { requestId } from "./web/middleware/request-id";
import { requestLogger } from "./web/middleware/request-logger";
import { newCors, securityHeaders } from "./web/middleware/security";
import { newV1Router } from "./web/router/v1/index";

const app = express();

if (config.SECURITY.TRUST_PROXY > 0) {
    // Behind a load balancer: use the real client address for logs and rate limits
    app.set("trust proxy", config.SECURITY.TRUST_PROXY);
}

app.use(securityHeaders);
app.use(requestId);
app.use(requestLogger);
app.use(newCors(config.SECURITY.WEB_ORIGIN));
app.use(API_PREFIX, newRateLimit(config.SECURITY.RATE_LIMIT_PER_MINUTE));
app.use(express.json({ limit: JSON_BODY_LIMIT }));

// Resolves when every route is in place: wait for it before listening
export const appReady: Promise<void> = (async () => {
    await initializeDBConnection();

    const postRepo = await newPostRepo();
    const postService = await newPostService(postRepo);
    const postV1Controller = await newPostV1Controller(postService);
    const v1Router = await newV1Router({
        postController: postV1Controller,
    });

    app.use(API_PREFIX, v1Router);
    app.use(globalErrorHandler);
})();

export default app;
