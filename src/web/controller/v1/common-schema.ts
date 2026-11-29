import Joi from "joi";
import { PAGINATION, SEARCH_MAX_LENGTH } from "../../../constant/api";

export const idParamsSchema = Joi.object({
    id: Joi.string().guid({ version: "uuidv4" }).required(),
});

export const listFields = {
    // An empty search box means "no search"
    search: Joi.string().trim().max(SEARCH_MAX_LENGTH).empty(""),
    offset: Joi.number().integer().min(0).default(0),
    limit: Joi.number().integer().min(1).max(PAGINATION.MAX_LIST_LIMIT).default(PAGINATION.DEFAULT_LIST_LIMIT),
};
