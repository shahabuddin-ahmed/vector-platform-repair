import { Router } from "express";
import { PostControllerInterface } from "../../controller/v1/post";

export const newPostRouter = async (postController: PostControllerInterface): Promise<Router> => {
    const router = Router();

    router.post("/", postController.create);
    router.get("/", postController.list);
    router.get("/:id", postController.getById);
    router.patch("/:id", postController.update);
    router.delete("/:id", postController.remove);

    return router;
};
