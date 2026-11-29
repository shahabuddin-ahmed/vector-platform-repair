import { Request, Response } from "express";
import Joi from "joi";
import { HttpStatus } from "../../../constant/http";
import { DEFAULT_AUTHOR, POST_LIMITS } from "../../../constant/post";
import { PostServiceInterface } from "../../../service/post";
import { Controller } from "../controller";
import { idParamsSchema, listFields } from "./common-schema";

export interface PostControllerInterface {
    create(req: Request, res: Response): any;
    list(req: Request, res: Response): any;
    getById(req: Request, res: Response): any;
    update(req: Request, res: Response): any;
    remove(req: Request, res: Response): any;
}

const changeableFields = {
    title: Joi.string().trim().min(1).max(POST_LIMITS.TITLE_MAX),
    // Not trimmed: leading spaces can matter in Markdown. It only has to hold something.
    content: Joi.string()
        .max(POST_LIMITS.CONTENT_MAX)
        .pattern(/\S/)
        .messages({ "string.pattern.base": "{{#label}} must not be blank" }),
    author: Joi.string().trim().min(1).max(POST_LIMITS.AUTHOR_MAX),
    tags: Joi.array()
        .items(Joi.string().trim().min(1).max(POST_LIMITS.TAG_MAX))
        .unique()
        .max(POST_LIMITS.TAGS_MAX_COUNT),
    published: Joi.boolean(),
};

const createSchema = Joi.object({
    ...changeableFields,
    title: changeableFields.title.required(),
    content: changeableFields.content.required(),
    author: changeableFields.author.default(DEFAULT_AUTHOR),
    tags: changeableFields.tags.default([]),
    published: changeableFields.published.default(false),
});

const updateSchema = Joi.object(changeableFields).min(1);

const listSchema = Joi.object({
    ...listFields,
    published: Joi.boolean(),
});

export class PostController extends Controller implements PostControllerInterface {
    constructor(private postService: PostServiceInterface) {
        super();
    }

    create = async (req: Request, res: Response): Promise<any> => {
        const { value } = await this.validateRequest(createSchema, req.body);
        const data = await this.postService.create(value);
        return this.sendResponse({ response: data }, HttpStatus.CREATED, res);
    };

    list = async (req: Request, res: Response): Promise<any> => {
        const { value } = await this.validateRequest(listSchema, req.query);
        const data = await this.postService.list(value);
        return this.sendResponse({ response: data }, HttpStatus.OK, res);
    };

    getById = async (req: Request, res: Response): Promise<any> => {
        const { value: params } = await this.validateRequest(idParamsSchema, req.params);
        const id = await this.postService.resolveId(params.id);
        const data = await this.postService.getById(id);
        return this.sendResponse({ response: data }, HttpStatus.OK, res);
    };

    update = async (req: Request, res: Response): Promise<any> => {
        const { value: params } = await this.validateRequest(idParamsSchema, req.params);
        const { value: body } = await this.validateRequest(updateSchema, req.body);
        const id = await this.postService.resolveId(params.id);
        const data = await this.postService.update(id, body);
        return this.sendResponse({ response: data }, HttpStatus.OK, res);
    };

    remove = async (req: Request, res: Response): Promise<any> => {
        const { value } = await this.validateRequest(idParamsSchema, req.params);
        await this.postService.remove(await this.postService.resolveId(value.id));
        return this.sendResponse({ response: { deleted: true } }, HttpStatus.OK, res);
    };
}

export const newPostV1Controller = async (postService: PostServiceInterface): Promise<PostController> => {
    return new PostController(postService);
};
