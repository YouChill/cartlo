// Rules for list, template and API input. Server actions are public
// endpoints: their arguments can be anything, whatever TypeScript says.

export const VALID_UNITS = ['szt', 'g', 'kg', 'ml', 'l'] as const;
export const MAX_NAME_LENGTH = 100;
/** What NUMERIC(10,2) can sensibly hold; smaller amounts would round to 0. */
export const MIN_QUANTITY = 0.01;
export const MAX_QUANTITY = 9999.99;

/** The trimmed name, or null when it is not text, empty or too long. */
export function parseName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= MAX_NAME_LENGTH ? name : null;
}

export function isValidQuantity(value: unknown): value is number {
  return (
    typeof value === 'number' && value >= MIN_QUANTITY && value <= MAX_QUANTITY
  );
}

export function isValidUnit(value: unknown): value is string {
  return (VALID_UNITS as readonly unknown[]).includes(value);
}

export const NAME_ERROR = `Nazwa musi mieć od 1 do ${MAX_NAME_LENGTH} znaków`;
export const QUANTITY_ERROR = `Ilość musi być od ${MIN_QUANTITY} do ${MAX_QUANTITY}`;
export const UNIT_ERROR = 'Nieprawidłowa jednostka';
