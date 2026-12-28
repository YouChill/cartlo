-- =============================================================================
-- Make a family's products unique by case-insensitive name.
--
-- products_name_family_idx (name, family_id) is case-sensitive, so "Hummus" and
-- "hummus" could coexist with different categories. Merge such rows into the
-- most used one (the one that applied so far), then add the unique index.
-- No table references products.id. Global products are covered by
-- migration_products_global_uq.sql. The code works with or without this.
-- =============================================================================

BEGIN;

WITH ranked AS (
  SELECT id,
         row_number() OVER w AS rn,
         sum(usage_count) OVER (PARTITION BY family_id, lower(name)) AS total
  FROM public.products
  WHERE family_id IS NOT NULL
  WINDOW w AS (
    PARTITION BY family_id, lower(name)
    ORDER BY usage_count DESC, id ASC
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

CREATE UNIQUE INDEX IF NOT EXISTS products_family_name_uq
  ON public.products (lower(name), family_id)
  WHERE family_id IS NOT NULL;

COMMIT;
