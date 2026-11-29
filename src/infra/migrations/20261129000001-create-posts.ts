import { Migration } from "../migrator";

// MySQL commits every table change on its own, so a migration changes one table
export const up: Migration = async ({ context: queryInterface }) => {
    await queryInterface.sequelize.query(
        `CREATE TABLE posts (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT,
            public_id CHAR(36) NOT NULL COMMENT 'Random ID used by the API; the number id never leaves the server',
            title VARCHAR(150) NOT NULL,
            content TEXT NOT NULL,
            author VARCHAR(100) NOT NULL DEFAULT 'anonymous',
            tags JSON NOT NULL DEFAULT (JSON_ARRAY()),
            published BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
            updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
            PRIMARY KEY (id),
            UNIQUE KEY uq_posts_public_id (public_id),
            KEY idx_posts_created_at (created_at),
            KEY idx_posts_published_created_at (published, created_at),
            CONSTRAINT ck_posts_title CHECK (CHAR_LENGTH(TRIM(title)) > 0)
        ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
    );
};

export const down: Migration = async ({ context: queryInterface }) => {
    await queryInterface.dropTable("posts");
};
