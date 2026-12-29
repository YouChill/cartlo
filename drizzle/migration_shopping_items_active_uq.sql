-- =============================================================================
-- Allow a product only once among a family's unchecked items.
--
-- The app checks this before writing, but only the index stops two people
-- adding the same product at the same moment. Existing duplicates are merged
-- into the newest item. Checked items are not affected.
--
-- Run AFTER deploying the code that comes with it: older code reports an error
-- when an item is unchecked while the same product is already on the list.
-- =============================================================================

BEGIN;

DELETE FROM public.shopping_items s
USING (
  SELECT id,
         row_number() OVER (
           PARTITION BY family_id, lower(product_name)
           ORDER BY created_at DESC, id ASC
         ) AS rn
  FROM public.shopping_items
  WHERE NOT is_checked
) ranked
WHERE s.id = ranked.id AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS shopping_items_active_name_uq
  ON public.shopping_items (family_id, lower(product_name))
  WHERE NOT is_checked;

COMMIT;
