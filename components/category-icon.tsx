import { createElement } from 'react';
import type { LucideProps } from 'lucide-react';
import { getCategoryIcon } from '@/lib/category-icons';

/** A category's icon, looked up by the name stored in the database. */
export function CategoryIcon({
  name,
  ...props
}: Omit<LucideProps, 'name' | 'ref'> & { name: string }) {
  return createElement(getCategoryIcon(name), props);
}
