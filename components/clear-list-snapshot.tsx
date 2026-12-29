'use client';

import { useEffect } from 'react';
import { clearListSnapshot } from '@/lib/shopping/list-snapshot';

/** Rendered where the user has no list to see: login and onboarding. */
export function ClearListSnapshot() {
  useEffect(() => clearListSnapshot(), []);
  return null;
}
