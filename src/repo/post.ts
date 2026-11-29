import { Op, WhereOptions } from "sequelize";
import Post, { PostInterface } from "../model/post";
import { containsPattern } from "../utils/utility";

export interface PostFilter {
    search?: string;
    published?: boolean;
}

export interface PostRepoInterface {
    create(post: PostInterface): Promise<PostInterface>;
    findById(id: number): Promise<PostInterface | null>;
    findByPublicId(publicId: string): Promise<PostInterface | null>;
    list(filter: PostFilter, offset: number, limit: number): Promise<PostInterface[]>;
    count(filter: PostFilter): Promise<number>;
    update(id: number, update: Partial<PostInterface>): Promise<[number]>;
    delete(id: number): Promise<number>;
}

const filterOf = ({ search, published }: PostFilter): WhereOptions<PostInterface> => {
    const conditions: WhereOptions<PostInterface>[] = [];
    if (published !== undefined) {
        conditions.push({ published });
    }
    if (search) {
        const pattern = containsPattern(search);
        conditions.push({ [Op.or]: [{ title: { [Op.like]: pattern } }, { author: { [Op.like]: pattern } }] });
    }
    return { [Op.and]: conditions };
};

export class PostRepo implements PostRepoInterface {
    public async create(post: PostInterface): Promise<PostInterface> {
        return Post.create(post);
    }

    public async findById(id: number): Promise<PostInterface | null> {
        return Post.findByPk(id);
    }

    public async findByPublicId(publicId: string): Promise<PostInterface | null> {
        return Post.findOne({ where: { publicId } });
    }

    public async list(filter: PostFilter, offset: number, limit: number): Promise<PostInterface[]> {
        return Post.findAll({
            where: filterOf(filter),
            offset,
            limit,
            order: [
                ["createdAt", "DESC"],
                ["id", "DESC"],
            ],
        });
    }

    public async count(filter: PostFilter): Promise<number> {
        return Post.count({ where: filterOf(filter) });
    }

    public async update(id: number, update: Partial<PostInterface>): Promise<[number]> {
        return Post.update(update, { where: { id } });
    }

    public async delete(id: number): Promise<number> {
        return Post.destroy({ where: { id } });
    }
}

export const newPostRepo = async (): Promise<PostRepoInterface> => {
    return new PostRepo();
};

export default PostRepo;
