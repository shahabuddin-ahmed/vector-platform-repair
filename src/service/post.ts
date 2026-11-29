import { randomUUID } from "crypto";
import { ERROR_CODES } from "../constant/error";
import { PostInterface } from "../model/post";
import { PostFilter, PostRepoInterface } from "../repo/post";
import { NotFoundException } from "../web/exception/not-found-exception";

export interface PostInput {
    title: string;
    content: string;
    author: string;
    tags: string[];
    published: boolean;
}

export interface PostView extends PostInput {
    // The public UUID; the number id stays inside the server
    id: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface PostListQuery extends PostFilter {
    offset: number;
    limit: number;
}

export interface PostList {
    data: PostView[];
    offset: number;
    limit: number;
    total: number;
}

export interface PostServiceInterface {
    create(input: PostInput): Promise<PostView>;
    getById(id: number): Promise<PostView>;
    list(query: PostListQuery): Promise<PostList>;
    update(id: number, update: Partial<PostInput>): Promise<PostView>;
    resolveId(publicId: string): Promise<number>;
    remove(id: number): Promise<boolean>;
}

const toView = (post: PostInterface): PostView => ({
    id: post.publicId,
    title: post.title,
    content: post.content,
    author: post.author,
    tags: post.tags,
    published: post.published,
    createdAt: post.createdAt as Date,
    updatedAt: post.updatedAt as Date,
});

export class PostService implements PostServiceInterface {
    constructor(private postRepo: PostRepoInterface) {}

    async create(input: PostInput): Promise<PostView> {
        const created = await this.postRepo.create({ ...input, publicId: randomUUID() });
        return toView(created);
    }

    async getById(id: number): Promise<PostView> {
        const found = await this.postRepo.findById(id);
        if (!found) {
            throw new NotFoundException(ERROR_CODES.E_POST_NOT_FOUND);
        }
        return toView(found);
    }

    async list({ offset, limit, ...filter }: PostListQuery): Promise<PostList> {
        const [data, total] = await Promise.all([
            this.postRepo.list(filter, offset, limit),
            this.postRepo.count(filter),
        ]);
        return { data: data.map(toView), offset, limit, total };
    }

    async update(id: number, update: Partial<PostInput>): Promise<PostView> {
        await this.postRepo.update(id, update);
        return this.getById(id);
    }

    async resolveId(publicId: string): Promise<number> {
        const found = await this.postRepo.findByPublicId(publicId);
        if (!found) {
            throw new NotFoundException(ERROR_CODES.E_POST_NOT_FOUND);
        }
        return found.id as number;
    }

    async remove(id: number): Promise<boolean> {
        const removed = await this.postRepo.delete(id);
        if (removed === 0) {
            throw new NotFoundException(ERROR_CODES.E_POST_NOT_FOUND);
        }
        return true;
    }
}

export const newPostService = async (postRepo: PostRepoInterface): Promise<PostService> => {
    return new PostService(postRepo);
};
