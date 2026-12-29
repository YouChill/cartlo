'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, Minus, Plus, Search } from 'lucide-react';
import {
  useProductSuggestions,
  type ProductSuggestion,
} from '@/hooks/use-product-suggestions';
import { getCategoryIcon } from '@/lib/category-icons';
import { MAX_NAME_LENGTH } from '@/lib/shopping/validation';

const AVAILABLE_UNITS = ['szt', 'g', 'kg', 'ml', 'l'] as const;
type Unit = (typeof AVAILABLE_UNITS)[number];

export type NewProduct = {
  name: string;
  quantity: number;
  unit: string;
  /** Best guess from the catalog, shown until the server confirms. */
  category: { id: string; name: string | null; icon: string | null } | null;
};

export function AddProductInput({
  onAdd,
}: {
  onAdd: (product: NewProduct) => Promise<{ success: boolean; error?: string }>;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { suggestions, isLoading, search, reset } = useProductSuggestions();
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [quantity, setQuantity] = useState(1);
  const [unit, setUnit] = useState<Unit>('szt');
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        inputRef.current &&
        !inputRef.current.parentElement?.parentElement?.contains(
          e.target as Node,
        )
      ) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleAddProduct = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;

    const match: ProductSuggestion | undefined = suggestions.find(
      (s) => s.name.toLowerCase() === trimmed.toLowerCase(),
    );

    // Clear right away so the next product can be typed while this one saves.
    setError(null);
    setShowDropdown(false);
    setSelectedIndex(-1);
    setValue('');
    setQuantity(1);
    setUnit('szt');
    reset();
    inputRef.current?.focus();

    const result = await onAdd({
      name: trimmed,
      quantity,
      unit,
      category: match?.category_id
        ? {
            id: match.category_id,
            name: match.category_name,
            icon: match.category_icon,
          }
        : null,
    });
    if (!result.success) {
      setError(`${trimmed}: ${result.error ?? 'Wystąpił błąd'}`);
    }
  };

  const handleSubmit = () => {
    const selected =
      selectedIndex >= 0 ? suggestions.at(selectedIndex) : undefined;
    handleAddProduct(selected?.name ?? value);
  };

  const handleQuantityChange = (delta: number) => {
    const step = unit === 'g' || unit === 'ml' ? 50 : 1;
    const adjusted =
      unit === 'g' || unit === 'ml'
        ? Math.max(step, quantity + delta * step)
        : Math.max(1, quantity + delta);
    setQuantity(adjusted);
  };

  const handleUnitChange = (newUnit: Unit) => {
    setUnit(newUnit);
    // Reset quantity to sensible default when switching unit type
    if ((newUnit === 'g' || newUnit === 'ml') && quantity < 50) {
      setQuantity(50);
    } else if (
      newUnit !== 'g' &&
      newUnit !== 'ml' &&
      quantity >= 50 &&
      (unit === 'g' || unit === 'ml')
    ) {
      setQuantity(1);
    }
  };

  const formatQuantity = (qty: number) =>
    qty % 1 === 0 ? qty.toFixed(0) : qty.toString();

  // Check if typed value exactly matches any suggestion
  const exactMatch = suggestions.some(
    (s) => s.name.toLowerCase() === value.trim().toLowerCase(),
  );

  // Total items in dropdown: suggestions + "add as new" (if no exact match)
  const showAddNew = value.trim() && !exactMatch;
  const totalItems = suggestions.length + (showAddNew ? 1 : 0);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
      setSelectedIndex(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (showDropdown && totalItems > 0) {
        setSelectedIndex((prev) => (prev < totalItems - 1 ? prev + 1 : 0));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (showDropdown && totalItems > 0) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : totalItems - 1));
      }
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setValue(newValue);
    if (error) setError(null);
    search(newValue);
    // Open as soon as there is something to type-ahead on: the dropdown shows
    // the "add as new" row immediately and fills in suggestions as they land.
    setShowDropdown(newValue.trim().length > 0);
    setSelectedIndex(-1);
  };

  return (
    <div className="relative px-4 pb-2 pt-3">
      <div
        className={`rounded-2xl border-[1.5px] bg-surface shadow-sm transition-colors ${
          error
            ? 'border-error-text'
            : 'border-border focus-within:border-mint-400 focus-within:shadow-[0_0_0_3px_rgba(74,222,128,0.15)]'
        }`}
      >
        {/* Search row */}
        <div className="flex items-center gap-3 px-4 py-3">
          <Search size={20} className="shrink-0 text-text-tertiary" />
          <input
            ref={inputRef}
            type="text"
            value={value}
            maxLength={MAX_NAME_LENGTH}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              if (value.trim()) setShowDropdown(true);
            }}
            placeholder="Dodaj produkt..."
            autoComplete="off"
            role="combobox"
            aria-expanded={showDropdown}
            aria-autocomplete="list"
            className="min-w-0 flex-1 bg-transparent text-base text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:opacity-50"
          />
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!value.trim()}
            className="shrink-0 text-mint-500 transition-opacity disabled:opacity-30"
            aria-label="Dodaj produkt"
          >
            <Plus size={24} />
          </button>
        </div>

        {/* Quantity + unit row */}
        <div className="flex items-center gap-2 border-t border-border-light px-4 py-2">
          {/* Quantity controls */}
          <div className="flex items-center gap-1 rounded-xl border border-border bg-background px-1 py-0.5">
            <button
              type="button"
              onClick={() => handleQuantityChange(-1)}
              disabled={
                unit === 'g' || unit === 'ml' ? quantity <= 50 : quantity <= 1
              }
              className="flex h-6 w-6 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-mint-50 hover:text-mint-600 disabled:opacity-30"
              aria-label="Zmniejsz ilość"
            >
              <Minus size={14} />
            </button>
            <span className="min-w-[2.5rem] text-center text-sm font-semibold text-text-primary">
              {formatQuantity(quantity)}
            </span>
            <button
              type="button"
              onClick={() => handleQuantityChange(1)}
              className="flex h-6 w-6 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-mint-50 hover:text-mint-600 disabled:opacity-30"
              aria-label="Zwiększ ilość"
            >
              <Plus size={14} />
            </button>
          </div>

          {/* Unit selector */}
          <div className="flex items-center gap-0.5 rounded-xl border border-border bg-background px-1 py-0.5">
            {AVAILABLE_UNITS.map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => {
                  if (u !== unit) handleUnitChange(u);
                }}
                className={`rounded-lg px-2 py-0.5 text-xs font-medium transition-colors ${
                  u === unit
                    ? 'bg-mint-500 text-white'
                    : 'text-text-tertiary hover:bg-mint-50 hover:text-mint-600'
                }`}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && <p className="mt-1.5 px-1 text-xs text-error-text">{error}</p>}

      {/* Autocomplete dropdown */}
      {showDropdown && totalItems > 0 && (
        <div
          ref={dropdownRef}
          className="absolute left-4 right-4 z-30 mt-1 max-h-[360px] origin-top animate-slide-down overflow-y-auto overflow-x-hidden rounded-2xl border border-border bg-surface shadow-lg"
          role="listbox"
        >
          {isLoading && suggestions.length === 0 && (
            <div className="flex items-center gap-2 px-4 py-3 text-sm text-text-tertiary">
              <Loader2 size={14} className="animate-spin" />
              Szukam produktów...
            </div>
          )}

          {suggestions.map((suggestion, index) => {
            const Icon = suggestion.category_icon
              ? getCategoryIcon(suggestion.category_icon)
              : null;

            return (
              <div
                key={suggestion.id}
                role="option"
                aria-selected={selectedIndex === index}
                onClick={() => handleAddProduct(suggestion.name)}
                className={`flex cursor-pointer items-center gap-3 px-4 py-3 ${
                  selectedIndex === index ? 'bg-mint-50' : 'hover:bg-mint-50'
                } ${index > 0 ? 'border-t border-border-light' : ''}`}
              >
                <span className="flex-1 text-base text-text-primary">
                  {suggestion.name}
                </span>
                {suggestion.category_name && (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-text-tertiary">
                    {Icon && <Icon size={12} />}
                    {suggestion.category_name}
                  </span>
                )}
              </div>
            );
          })}

          {/* "Add as new" option */}
          {showAddNew && (
            <div
              role="option"
              aria-selected={selectedIndex === suggestions.length}
              onClick={() => handleAddProduct(value)}
              className={`flex cursor-pointer items-center gap-2 border-t border-border-light px-4 py-3 ${
                selectedIndex === suggestions.length
                  ? 'bg-mint-200'
                  : 'bg-mint-100 hover:bg-mint-200'
              }`}
            >
              <Plus size={16} className="shrink-0 text-mint-600" />
              <span className="text-base text-mint-600">
                Dodaj &ldquo;{value.trim()}&rdquo; jako nowy
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
