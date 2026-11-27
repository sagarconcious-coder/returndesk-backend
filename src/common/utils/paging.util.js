// List endpoints accept ?limit=&offset= (or ?page=) and always apply a limit,
// so a list can never grow into an unbounded response as data accumulates.
// Responses stay plain arrays; callers wanting more pass a higher offset/page.
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 500;

export const parsePaging = (query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) => {
  const toInt = (v) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const limit = Math.min(Math.max(toInt(query.limit) ?? defaultLimit, 1), maxLimit);
  const page = toInt(query.page);
  const offset = toInt(query.offset) ?? (page && page > 1 ? (page - 1) * limit : 0);
  return { limit, offset };
};

// Appends LIMIT/OFFSET placeholders to a parameterised query. With no paging given
// (internal callers) the default limit still applies.
export const pagingSql = (params, paging = {}) => {
  const { limit, offset } = paging.limit ? paging : parsePaging({});
  params.push(limit, offset);
  return ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
};
