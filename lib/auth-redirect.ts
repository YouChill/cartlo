/**
 * Validate a post-login redirect target so it can only point to an internal
 * path on the same origin (preventing open-redirect attacks like `//evil.com`
 * or `https://evil.com`).
 */
export function sanitizeCallbackUrl(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) {
    return null;
  }
  if (/[\r\n\t]/.test(raw)) return null;

  try {
    const parsed = new URL(raw, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return null;
    // Prevent redirect loops back to the login page itself
    if (parsed.pathname === '/login' || parsed.pathname.startsWith('/login/')) {
      return null;
    }
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return null;
  }
}

/**
 * Build a `/login` redirect path that preserves the requested internal URL
 * (pathname + query string) via `callbackUrl`.
 */
export function buildLoginRedirectPath(
  pathname: string,
  search: string = '',
): string {
  const target = sanitizeCallbackUrl(`${pathname}${search}`);
  if (!target || target === '/') return '/login';
  return `/login?callbackUrl=${encodeURIComponent(target)}`;
}

/**
 * Build an `/onboarding` redirect path that preserves `callbackUrl` so new
 * users return to their intended destination (e.g. `/import?i=...`) once they
 * create a family.
 */
export function buildOnboardingRedirectPath(
  callbackUrl: string | null | undefined,
): string {
  const safe = sanitizeCallbackUrl(callbackUrl);
  if (!safe || safe === '/') return '/onboarding';
  return `/onboarding?callbackUrl=${encodeURIComponent(safe)}`;
}
