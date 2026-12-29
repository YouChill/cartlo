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
-- a category, then the most used, and add up the usage. Nothing references
-- products.id.
WITH ranked AS (
  SELECT id,
         row_number() OVER w AS rn,
         sum(usage_count) OVER (PARTITION BY lower(name)) AS total
  FROM public.products
  WHERE family_id IS NULL
  WINDOW w AS (
    PARTITION BY lower(name)
    ORDER BY (category_id IS NULL), usage_count DESC, (embedding IS NULL), id
  )
), kept AS (
  UPDATE public.products p
  SET usage_count = r.total
  FROM ranked r
  WHERE p.id = r.id AND r.rn = 1 AND p.usage_count <> r.total
)
DELETE FROM public.products p
USING ranked r
WHERE p.id = r.id AND r.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "products_global_name_uq"
  ON "products" USING btree (lower("name"))
  WHERE "products"."family_id" IS NULL;
