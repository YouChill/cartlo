'use client';

import { useEffect } from 'react';
import { clearListSnapshot } from '@/lib/shopping/list-snapshot';

/** Rendered on the login page: nobody is signed in, so drop the saved list. */
export function ClearListSnapshot() {
  useEffect(() => clearListSnapshot(), []);
  return null;
}
