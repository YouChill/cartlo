'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';
import { profiles } from '@/lib/db/schema';
import { MAX_IMPORT_ITEMS } from '@/lib/shopping/import-url';
import {
  bulkAddShoppingItems,
  type BulkItemInput,
} from '@/lib/shopping/service';
import {
  NAME_ERROR,
  QUANTITY_ERROR,
  UNIT_ERROR,
  isValidQuantity,
  isValidUnit,
  parseName,
} from '@/lib/shopping/validation';

export type ImportItemPayload = {
  product_name: string;
  quantity?: number;
  unit?: string;
  category?: string | null;
};

export type ImportActionError = {
  success: false;
  error: string;
};

/**
 * Bulk-add products selected on the `/import` preview page to the user's
 * family shopping list, then revalidate `/` and redirect with a summary.
 */
export async function importShoppingItems(
  items: ImportItemPayload[],
): Promise<ImportActionError> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return { success: false, error: 'Nie jesteś zalogowany' };
  }

  const [profile] = await db
    .select({ familyId: profiles.familyId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!profile?.familyId) {
    return { success: false, error: 'Nie należysz do rodziny' };
  }

  if (!Array.isArray(items) || items.length === 0) {
    return { success: false, error: 'Wybierz co najmniej jeden produkt' };
  }

  if (items.length > MAX_IMPORT_ITEMS) {
    return {
      success: false,
      error: `Możesz zaimportować maksymalnie ${MAX_IMPORT_ITEMS} pozycji naraz`,
    };
  }

  const inputs: BulkItemInput[] = [];
  for (let i = 0; i < items.length; i++) {
    const entry = items[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { success: false, error: `Nieprawidłowa pozycja nr ${i + 1}` };
    }

    const productName = parseName(entry.product_name);
    if (!productName) {
      return { success: false, error: `Pozycja nr ${i + 1}: ${NAME_ERROR}` };
    }

    if (entry.quantity !== undefined && !isValidQuantity(entry.quantity)) {
      return {
        success: false,
        error: `Pozycja nr ${i + 1}: ${QUANTITY_ERROR}`,
      };
    }

    if (entry.unit !== undefined && !isValidUnit(entry.unit)) {
      return { success: false, error: `Pozycja nr ${i + 1}: ${UNIT_ERROR}` };
    }

    let categoryName: string | null | undefined;
    if (entry.category !== undefined && entry.category !== null) {
      if (typeof entry.category !== 'string') {
        return {
          success: false,
          error: `Pozycja nr ${i + 1}: Nieprawidłowa kategoria`,
        };
      }
      categoryName = entry.category.trim() || null;
    }

    inputs.push({
      productName,
      categoryName,
      quantity: entry.quantity,
      unit: entry.unit,
    });
  }

  let addedCount: number;
  let skippedCount: number;
  try {
    const result = await bulkAddShoppingItems({
      familyId: profile.familyId,
      profileId: userId,
      items: inputs,
    });
    addedCount = result.added.length;
    skippedCount = result.skipped.length;
  } catch (err) {
    console.error('[importShoppingItems] Bulk add failed:', err);
    return {
      success: false,
      error: 'Nie udało się dodać produktów. Spróbuj ponownie.',
    };
  }

  revalidatePath('/');

  const params = new URLSearchParams();
  params.set('imported', String(addedCount));
  if (skippedCount > 0) {
    params.set('skipped', String(skippedCount));
  }
  redirect(`/?${params.toString()}`);
}
