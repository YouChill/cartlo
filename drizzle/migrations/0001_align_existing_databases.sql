-- Brings a database that predates recorded migrations in line with the
-- baseline. Does nothing on a new one.

-- Constraints created by hand-written SQL had other names; later generated
-- migrations refer to them by the names Drizzle uses.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('api_keys', 'api_keys_agent_profile_id_fkey', 'api_keys_agent_profile_id_profiles_id_fk'),
      ('api_keys', 'api_keys_family_id_fkey', 'api_keys_family_id_families_id_fk'),
      ('api_keys', 'api_keys_key_hash_key', 'api_keys_key_hash_unique'),
      ('password_reset_tokens', 'password_reset_tokens_token_hash_key', 'password_reset_tokens_token_hash_unique'),
      ('password_reset_tokens', 'password_reset_tokens_user_id_fkey', 'password_reset_tokens_user_id_users_id_fk'),
      ('template_items', 'template_items_category_id_fkey', 'template_items_category_id_categories_id_fk'),
      ('template_items', 'template_items_template_id_fkey', 'template_items_template_id_templates_id_fk'),
      ('templates', 'templates_created_by_fkey', 'templates_created_by_profiles_id_fk'),
      ('templates', 'templates_family_id_fkey', 'templates_family_id_families_id_fk')
    ) AS renames (table_name, old_name, new_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = c.old_name
        AND conrelid = to_regclass('public.' || c.table_name)
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I',
        c.table_name, c.old_name, c.new_name
      );
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- Global products repeated under the same name: keep one of each, preferring
-- a category, then the most used. It takes over the summed usage and, if it
-- has none, an embedding (made from the lower-case name, so equal for all).
-- Nothing references products.id.
WITH ranked AS (
  SELECT id,
         lower(name) AS key,
         row_number() OVER (
           PARTITION BY lower(name)
           ORDER BY (category_id IS NULL), usage_count DESC,
                    (embedding IS NULL), id
         ) AS rn
  FROM public.products
  WHERE family_id IS NULL
), totals AS (
  SELECT lower(name) AS key,
         sum(usage_count) AS usage_count,
         (array_agg(embedding) FILTER (WHERE embedding IS NOT NULL))[1]
           AS embedding
  FROM public.products
  WHERE family_id IS NULL
  GROUP BY lower(name)
  HAVING count(*) > 1
), kept AS (
  UPDATE public.products p
  SET usage_count = t.usage_count,
      embedding = coalesce(p.embedding, t.embedding)
  FROM ranked r
  JOIN totals t ON t.key = r.key
  WHERE p.id = r.id AND r.rn = 1
)
DELETE FROM public.products p
USING ranked r
WHERE p.id = r.id AND r.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "products_global_name_uq"
  ON "products" USING btree (lower("name"))
  WHERE "products"."family_id" IS NULL;
--> statement-breakpoint
-- Were only in hand-run SQL files, so a database set up with db:push may lack
-- them.
CREATE INDEX IF NOT EXISTS "idx_products_embedding"
  ON "products" USING hnsw ("embedding" vector_cosine_ops)
  WITH (m=16,ef_construction=64);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_template_items_template_id"
  ON "template_items" USING btree ("template_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_templates_family_id"
  ON "templates" USING btree ("family_id");
