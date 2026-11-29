// The column sizes in the posts migration match these
export const POST_LIMITS = {
    TITLE_MAX: 150,
    // A TEXT column holds 65,535 bytes: this many characters always fit
    CONTENT_MAX: 16_000,
    AUTHOR_MAX: 100,
    TAG_MAX: 30,
    TAGS_MAX_COUNT: 10,
} as const;

export const DEFAULT_AUTHOR = "anonymous";
