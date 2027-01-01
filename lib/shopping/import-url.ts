import {
  VALID_UNITS,
  isValidQuantity,
  isValidUnit,
  parseName,
} from '@/lib/shopping/validation';

export const MAX_IMPORT_ITEMS = 100;

export type ImportUnit = (typeof VALID_UNITS)[number];

export type ParsedImportItem = {
  productName: string;
  quantity: number;
  unit: ImportUnit;
  category?: string;
};

export type ParseImportResult = {
  items: ParsedImportItem[];
  truncated: boolean;
  truncatedCount: number;
  skippedInvalidCount: number;
  skippedDuplicateCount: number;
};

/**
 * Parse `i` query parameters from `/import?i=<entry>&i=<entry>...`.
 *
 * Each entry uses `~` as separator with up to 4 fields:
 * `Name~quantity~unit~category` (fields after the first `~` are optional).
 */
const STRICT_QUANTITY_RE = /^\d+(?:[.,]\d+)?$/;

export function parseImportEntries(
  raw: string | string[] | undefined,
): ParseImportResult {
  const entries = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];

  const items: ParsedImportItem[] = [];
  const seenNames = new Set<string>();
  let truncatedCount = 0;
  let skippedInvalidCount = 0;
  let skippedDuplicateCount = 0;

  for (const entry of entries) {
    if (typeof entry !== 'string') {
      skippedInvalidCount++;
      continue;
    }

    const parts = entry.split('~');
    const rawName = parts[0] ?? '';
    const rawQty = parts[1];
    const rawUnit = parts[2];
    const rawCategory = parts.length > 3 ? parts.slice(3).join('~') : undefined;

    const productName = parseName(rawName);
    if (!productName) {
      skippedInvalidCount++;
      continue;
    }

    const normalizedName = productName.toLowerCase();
    if (seenNames.has(normalizedName)) {
      skippedDuplicateCount++;
      continue;
    }

    if (items.length >= MAX_IMPORT_ITEMS) {
      truncatedCount++;
      continue;
    }
    seenNames.add(normalizedName);

    let quantity = 1;
    const trimmedQty = rawQty?.trim() ?? '';
    if (trimmedQty !== '' && STRICT_QUANTITY_RE.test(trimmedQty)) {
      const parsed = Number(trimmedQty.replace(',', '.'));
      const rounded = Math.round(parsed * 100) / 100;
      if (Number.isFinite(rounded) && isValidQuantity(rounded)) {
        quantity = rounded;
      }
    }

    const normalizedUnit = rawUnit?.trim().toLowerCase();
    const unit: ImportUnit =
      normalizedUnit && isValidUnit(normalizedUnit)
        ? (normalizedUnit as ImportUnit)
        : 'szt';

    const trimmedCategory = rawCategory?.trim();
    const item: ParsedImportItem = {
      productName,
      quantity,
      unit,
      ...(trimmedCategory ? { category: trimmedCategory } : {}),
    };

    items.push(item);
  }

  return {
    items,
    truncated: truncatedCount > 0,
    truncatedCount,
    skippedInvalidCount,
    skippedDuplicateCount,
  };
}

/**
 * Convenience wrapper for parsing a raw query string or `URLSearchParams`
 * (e.g. `i=Mleko~2~l~Nabiał&i=Pomidory~500~g~Warzywa+i+owoce`).
 */
export function parseImportSearchParams(
  input: URLSearchParams | string,
): ParseImportResult {
  const params =
    typeof input === 'string'
      ? new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
      : input;
  return parseImportEntries(params.getAll('i'));
}
