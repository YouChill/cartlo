import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  generateEmbedding,
  findSimilarProducts,
  isEmbeddingConfigured,
} from '@/lib/embeddings';

export type ProductSuggestion = {
  id: string;
  name: string;
  category_id: string | null;
  category_name: string | null;
  category_icon: string | null;
};

/** A catalog row: everything the client needs to search and rank offline. */
export type CatalogProduct = ProductSuggestion & { usage_count: number };

export const DEFAULT_SUGGESTION_LIMIT = 8;
/** Safety cap; a real catalog is a few hundred rows. */
const CATALOG_LIMIT = 5000;

function toSuggestions(rows: Record<string, unknown>[]): ProductSuggestion[] {
  return (rows as unknown as ProductSuggestion[]).map((row) => ({
    id: row.id,
    name: row.name,
    category_id: row.category_id ?? null,
    category_name: row.category_name ?? null,
    category_icon: row.category_icon ?? null,
  }));
}

/**
 * Every product visible to the user (global + own family), one row per name.
 *
 * A family that re-categorizes a global product gets a family-scoped override
 * row with the same name (see `updateProductCategory`). The family row wins —
 * it carries the family's own category — but the group's highest usage_count
 * is what ranks it, so an override with usage_count = 0 doesn't sink a popular
 * product.
 */
export async function getProductCatalog(
  userId: string,
): Promise<CatalogProduct[]> {
  const result = await db.execute(sql`
    WITH visible AS (
      SELECT
        p.id, p.name, p.category_id, p.family_id, p.usage_count,
        MAX(p.usage_count) OVER (PARTITION BY lower(p.name)) AS group_usage
      FROM products p
      WHERE
        p.family_id IS NULL
        OR p.family_id = (
          SELECT family_id FROM profiles WHERE id = ${userId}::uuid
        )
    ),
    deduped AS (
      SELECT DISTINCT ON (lower(name))
        id, name, category_id, group_usage
      FROM visible
      ORDER BY lower(name), (family_id IS NOT NULL) DESC, usage_count DESC
    )
    SELECT
      d.id,
      d.name,
      d.category_id,
      c.name AS category_name,
      c.icon AS category_icon,
      d.group_usage AS usage_count
    FROM deduped d
    LEFT JOIN categories c ON c.id = d.category_id
    ORDER BY d.group_usage DESC, d.name ASC
    LIMIT ${CATALOG_LIMIT}
  `);

  return (result.rows as unknown as CatalogProduct[]).map((row) => ({
    ...row,
    usage_count: Number(row.usage_count),
  }));
}

/**
 * Embedding-backed suggestions, used to top up a thin local result set.
 *
 * This path calls the OpenAI embeddings API, so it costs hundreds of
 * milliseconds — the client requests it only after the results found in its
 * local copy of the catalog are already on screen.
 */
export async function searchProductSuggestionsSemantic(
  userId: string,
  query: string,
  excludeNames: string[] = [],
  limit: number = DEFAULT_SUGGESTION_LIMIT,
): Promise<ProductSuggestion[]> {
  const trimmed = query.trim();
  if (!trimmed || limit <= 0 || !isEmbeddingConfigured()) return [];

  const [profile] = (
    await db.execute(sql`
      SELECT family_id FROM profiles WHERE id = ${userId}::uuid LIMIT 1
    `)
  ).rows as { family_id: string | null }[];

  if (!profile?.family_id) return [];

  let similarIds: string[];
  try {
    const queryEmbedding = await generateEmbedding(trimmed);
    const similar = await findSimilarProducts(
      queryEmbedding,
      profile.family_id,
      { threshold: 0.7, limit: limit + excludeNames.length },
    );
    similarIds = similar.map((s) => s.id);
  } catch (err) {
    console.error('[searchProductSuggestions] Semantic search failed:', err);
    return [];
  }

  if (similarIds.length === 0) return [];

  const result = await db.execute(
    buildSemanticSuggestionQuery(
      similarIds,
      excludeNames.map((n) => n.trim().toLowerCase()),
      limit,
    ),
  );

  return toSuggestions(result.rows);
}

export function buildSemanticSuggestionQuery(
  similarIds: string[],
  excluded: string[],
  limit: number,
) {
  const idArray = sql`ARRAY[${sql.join(
    similarIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]`;

  return sql`
    WITH picked AS (
      SELECT DISTINCT ON (lower(p.name))
        p.id,
        p.name,
        p.category_id,
        p.family_id,
        p.usage_count
      FROM products p
      WHERE p.id = ANY(${idArray}::uuid[])
      ${
        excluded.length > 0
          ? sql`AND lower(p.name) NOT IN (${sql.join(
              excluded.map((n) => sql`${n}`),
              sql`, `,
            )})`
          : sql``
      }
      ORDER BY lower(p.name), (p.family_id IS NOT NULL) DESC, p.usage_count DESC
    )
    SELECT
      pk.id,
      pk.name,
      pk.category_id,
      c.name AS category_name,
      c.icon AS category_icon
    FROM picked pk
    LEFT JOIN categories c ON c.id = pk.category_id
    -- keep the embedding's relevance order, not the usage ranking
    ORDER BY array_position(${idArray}::uuid[], pk.id), pk.name ASC
    LIMIT ${limit}
  `;
}
