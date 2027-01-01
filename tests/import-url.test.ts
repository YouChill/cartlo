import { describe, expect, it } from 'vitest';
import {
  MAX_IMPORT_ITEMS,
  parseImportEntries,
  parseImportSearchParams,
} from '@/lib/shopping/import-url';

describe('import URL parser', () => {
  it('parses full valid entries with Polish characters and + spaces', () => {
    const query =
      'i=Mleko~2~l~Nabia%C5%82&i=Chleb~1~szt~Pieczywo&i=Pomidory~500~g~Warzywa+i+owoce&i=%C5%BB%C3%B3%C5%82ty+ser~0,5~kg~Nabia%C5%82';
    const result = parseImportSearchParams(query);

    expect(result).toEqual({
      items: [
        { productName: 'Mleko', quantity: 2, unit: 'l', category: 'Nabiał' },
        {
          productName: 'Chleb',
          quantity: 1,
          unit: 'szt',
          category: 'Pieczywo',
        },
        {
          productName: 'Pomidory',
          quantity: 500,
          unit: 'g',
          category: 'Warzywa i owoce',
        },
        {
          productName: 'Żółty ser',
          quantity: 0.5,
          unit: 'kg',
          category: 'Nabiał',
        },
      ],
      truncated: false,
      truncatedCount: 0,
      skippedInvalidCount: 0,
      skippedDuplicateCount: 0,
    });
  });

  it('handles single entry, missing optional fields, and ~ inside category', () => {
    const single = parseImportEntries('Masło');
    expect(single.items).toEqual([
      { productName: 'Masło', quantity: 1, unit: 'szt' },
    ]);

    const partial = parseImportEntries([
      'Jajka~10',
      'Mąka~~kg',
      'Sok~750~ml~',
      'Bułki~~~Pieczywo',
      'Jogurt~1~szt~Nabiał~Bio',
    ]);
    expect(partial.items).toEqual([
      { productName: 'Jajka', quantity: 10, unit: 'szt' },
      { productName: 'Mąka', quantity: 1, unit: 'kg' },
      { productName: 'Sok', quantity: 750, unit: 'ml' },
      { productName: 'Bułki', quantity: 1, unit: 'szt', category: 'Pieczywo' },
      {
        productName: 'Jogurt',
        quantity: 1,
        unit: 'szt',
        category: 'Nabiał~Bio',
      },
    ]);
  });

  it('falls back to defaults for malformed/out-of-range quantities, rounds to 2 decimals, and validates units', () => {
    const result = parseImportEntries([
      'Woda~0~l~Napoje',
      'Cukier~-3~kg',
      'Ryż~10000~g',
      'Sól~dużo~opak',
      'Kasza~2kg~kg',
      'Płatki~5abc~szt',
      'Miód~1.2.3~szt',
      'Kawa~1e2~g',
      'Szafran~0.015~g',
      'Oliwa~0.01~L',
      'Makaron~9999.99~KG',
    ]);

    expect(result.items).toEqual([
      { productName: 'Woda', quantity: 1, unit: 'l', category: 'Napoje' },
      { productName: 'Cukier', quantity: 1, unit: 'kg' },
      { productName: 'Ryż', quantity: 1, unit: 'g' },
      { productName: 'Sól', quantity: 1, unit: 'szt' },
      { productName: 'Kasza', quantity: 1, unit: 'kg' },
      { productName: 'Płatki', quantity: 1, unit: 'szt' },
      { productName: 'Miód', quantity: 1, unit: 'szt' },
      { productName: 'Kawa', quantity: 1, unit: 'g' },
      { productName: 'Szafran', quantity: 0.02, unit: 'g' },
      { productName: 'Oliwa', quantity: 0.01, unit: 'l' },
      { productName: 'Makaron', quantity: 9999.99, unit: 'kg' },
    ]);
  });

  it('skips empty and overly long product names', () => {
    const tooLong = 'a'.repeat(101);
    const maxLen = 'b'.repeat(100);

    const result = parseImportEntries([
      '',
      '   ~2~szt',
      `${tooLong}~1~szt`,
      `${maxLen}~2~szt`,
    ]);

    expect(result.items).toEqual([
      { productName: maxLen, quantity: 2, unit: 'szt' },
    ]);
    expect(result.skippedInvalidCount).toBe(3);
  });

  it('deduplicates by normalized name preserving the first occurrence', () => {
    const result = parseImportEntries([
      'Mleko~2~l~Nabiał',
      'mleko~5~szt~Inne',
      '  MLEKO  ~1~l',
      'Chleb~1~szt',
    ]);

    expect(result.items).toEqual([
      { productName: 'Mleko', quantity: 2, unit: 'l', category: 'Nabiał' },
      { productName: 'Chleb', quantity: 1, unit: 'szt' },
    ]);
    expect(result.skippedDuplicateCount).toBe(2);
  });

  it('enforces the 100-item limit and counts excess entries (including repeated overflow items) as truncated', () => {
    const entries = [
      ...Array.from(
        { length: MAX_IMPORT_ITEMS },
        (_, idx) => `Produkt ${idx + 1}~1~szt`,
      ),
      'Nadmiar A~1~szt',
      'Nadmiar A~2~szt',
      'Nadmiar B~1~szt',
    ];

    const result = parseImportEntries(entries);

    expect(result.items).toHaveLength(MAX_IMPORT_ITEMS);
    expect(result.items[0].productName).toBe('Produkt 1');
    expect(result.items[MAX_IMPORT_ITEMS - 1].productName).toBe(
      `Produkt ${MAX_IMPORT_ITEMS}`,
    );
    expect(result.truncated).toBe(true);
    expect(result.truncatedCount).toBe(3);
    expect(result.skippedDuplicateCount).toBe(0);
  });

  it('returns an empty list when no entries are provided', () => {
    expect(parseImportEntries(undefined).items).toEqual([]);
    expect(parseImportSearchParams('').items).toEqual([]);
  });
});
