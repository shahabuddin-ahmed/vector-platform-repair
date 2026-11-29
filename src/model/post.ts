import { Model, DataTypes } from "sequelize";
import newSequelize from "../infra/sequelize";
import { PUBLIC_ID_LENGTH } from "../constant/database";
import { DEFAULT_AUTHOR, POST_LIMITS } from "../constant/post";

export interface PostInterface {
    id?: number;
    publicId: string;
    title: string;
    content: string;
    author: string;
    tags: string[];
    published: boolean;
    createdAt?: Date;
    updatedAt?: Date;
}

class Post extends Model<PostInterface> implements PostInterface {
    public id?: number;
    public publicId!: string;
    public title!: string;
    public content!: string;
    public author!: string;
    public tags!: string[];
    public published!: boolean;
    public readonly createdAt?: Date;
    public readonly updatedAt?: Date;
}

Post.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            autoIncrement: true,
            primaryKey: true,
        },
        publicId: {
            type: new DataTypes.CHAR(PUBLIC_ID_LENGTH),
            allowNull: false,
        },
        title: {
            type: new DataTypes.STRING(POST_LIMITS.TITLE_MAX),
            allowNull: false,
        },
        content: {
            type: DataTypes.TEXT,
            allowNull: false,
        },
        author: {
            type: new DataTypes.STRING(POST_LIMITS.AUTHOR_MAX),
            allowNull: false,
            defaultValue: DEFAULT_AUTHOR,
        },
        tags: {
            type: DataTypes.JSON,
            allowNull: false,
            defaultValue: [],
        },
        published: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: false,
        },
        // Without the 3, Sequelize drops the milliseconds before saving
        createdAt: DataTypes.DATE(3),
        updatedAt: DataTypes.DATE(3),
    },
    {
        tableName: "posts",
        freezeTableName: true,
        timestamps: true,
        underscored: true,
        sequelize: newSequelize(),
        modelName: "posts",
    }
);

export default Post;
