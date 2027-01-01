import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { importShoppingItems } from '@/app/(app)/import/actions';
import { login, register } from '@/app/(auth)/login/actions';
import {
  buildLoginRedirectPath,
  buildOnboardingRedirectPath,
  sanitizeCallbackUrl,
} from '@/lib/auth-redirect';
import { shoppingItems } from '@/lib/db/schema';
import { notifyListUpdate } from '@/lib/pusher/server';
import { MAX_IMPORT_ITEMS } from '@/lib/shopping/import-url';
import {
  clearData,
  createCategory,
  createFamily,
  createSchema,
  createUser,
  db,
  listItems,
} from './helpers/db';
import { signInAs } from './helpers/session';

// Capture the middleware callback passed into auth((req) => ...) in proxy.ts
const capturedProxy = vi.hoisted(() => ({
  handler: null as ((req: NextRequest & { auth: unknown }) => Response) | null,
}));

vi.mock('@/lib/auth', async () => {
  const session = await import('./helpers/session');
  return {
    ...session,
    LoginRateLimitError: class extends Error {},
    isReservedEmailDomain: () => false,
    signIn: vi.fn(async () => {}),
    auth: (fn?: (req: NextRequest & { auth: unknown }) => Response) => {
      if (typeof fn === 'function') {
        capturedProxy.handler = fn;
        return fn;
      }
      return null;
    },
  };
});

let familyId: string;
let userId: string;
let dairyId: string;
let bakeryId: string;

beforeAll(async () => {
  await createSchema();
  await import('@/proxy');
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearData();
  familyId = await createFamily();
  userId = await createUser(familyId, { email: 'jan@example.com' });
  dairyId = await createCategory('Nabiał');
  bakeryId = await createCategory('Pieczywo');
  signInAs(userId);
});

describe('importShoppingItems action', () => {
  it('requires a signed-in user with a family', async () => {
    signInAs(null);
    expect(
      await importShoppingItems([{ product_name: 'Mleko' }]),
    ).toMatchObject({ success: false });

    signInAs(await createUser(null));
    expect(
      await importShoppingItems([{ product_name: 'Mleko' }]),
    ).toMatchObject({ success: false });
  });

  it('validates items with Polish error messages and enforces the 100-item limit', async () => {
    expect(await importShoppingItems([])).toMatchObject({ success: false });
    expect(await importShoppingItems([{ product_name: '   ' }])).toMatchObject({
      success: false,
      error: expect.stringContaining('Nazwa'),
    });
    expect(
      await importShoppingItems([
        { product_name: 'Mleko', quantity: 0, unit: 'l' },
      ]),
    ).toMatchObject({
      success: false,
      error: expect.stringContaining('Ilość'),
    });
    expect(
      await importShoppingItems([
        { product_name: 'Mleko', quantity: 1, unit: 'ton' },
      ]),
    ).toMatchObject({
      success: false,
      error: expect.stringContaining('jednostka'),
    });

    const tooMany = Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => ({
      product_name: `Produkt ${i + 1}`,
    }));
    expect(await importShoppingItems(tooMany)).toMatchObject({
      success: false,
      error: expect.stringContaining('100'),
    });
  });

  it('adds items, matches categories diacritic-insensitively, skips duplicates, notifies Pusher and redirects', async () => {
    await db.insert(shoppingItems).values({
      familyId,
      productName: 'Chleb',
      categoryId: bakeryId,
      addedBy: userId,
    });

    await expect(
      importShoppingItems([
        { product_name: 'Mleko', quantity: 2, unit: 'l', category: 'nabial' },
        {
          product_name: 'Chleb',
          quantity: 1,
          unit: 'szt',
          category: 'Pieczywo',
        },
        { product_name: 'Masło', quantity: 1, unit: 'szt', category: null },
      ]),
    ).rejects.toThrow('REDIRECT /?imported=2&skipped=1');

    const rows = await listItems(familyId);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.productName === 'Mleko')).toMatchObject({
      quantity: '2.00',
      unit: 'l',
      categoryId: dairyId,
      addedBy: userId,
    });
    expect(rows.find((r) => r.productName === 'Masło')).toMatchObject({
      quantity: '1.00',
      unit: 'szt',
      categoryId: null,
      addedBy: userId,
    });
    expect(notifyListUpdate).toHaveBeenCalledWith(familyId);
    expect(revalidatePath).toHaveBeenCalledWith('/');
  });

  it('redirects with imported=0&skipped=N when every item is already on the list', async () => {
    await db.insert(shoppingItems).values({
      familyId,
      productName: 'Chleb',
      categoryId: bakeryId,
      addedBy: userId,
    });

    await expect(
      importShoppingItems([
        { product_name: 'Chleb', quantity: 1, unit: 'szt' },
      ]),
    ).rejects.toThrow('REDIRECT /?imported=0&skipped=1');
  });
});

describe('unauthenticated /import redirect and callbackUrl preservation', () => {
  it('sanitizes callbackUrl to prevent open redirects and loops', () => {
    expect(sanitizeCallbackUrl('/import?i=Mleko~2~l~Nabia%C5%82&i=Chleb')).toBe(
      '/import?i=Mleko~2~l~Nabia%C5%82&i=Chleb',
    );
    expect(sanitizeCallbackUrl('https://evil.com/import')).toBeNull();
    expect(sanitizeCallbackUrl('//evil.com/import')).toBeNull();
    expect(sanitizeCallbackUrl('/\\evil.com')).toBeNull();
    expect(sanitizeCallbackUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeCallbackUrl('/import\r\nSet-Cookie: a=b')).toBeNull();
    expect(sanitizeCallbackUrl('/login?callbackUrl=/import')).toBeNull();
    expect(sanitizeCallbackUrl('/login/extra')).toBeNull();
    expect(buildLoginRedirectPath('/import', '?i=Mleko~2~l')).toBe(
      '/login?callbackUrl=%2Fimport%3Fi%3DMleko~2~l',
    );
    expect(buildOnboardingRedirectPath('/import?i=Mleko~2~l')).toBe(
      '/onboarding?callbackUrl=%2Fimport%3Fi%3DMleko~2~l',
    );
  });

  it('redirects unauthenticated /import?i=... to /login with encoded callbackUrl and back when logged in', () => {
    const handler = capturedProxy.handler!;
    expect(handler).toBeTypeOf('function');

    const deepLink =
      'http://localhost:3000/import?i=Mleko~2~l~Nabia%C5%82&i=Chleb~1~szt~Pieczywo';
    const unauthReq = new NextRequest(deepLink) as NextRequest & {
      auth: unknown;
    };
    unauthReq.auth = null;

    const loginRedirect = handler(unauthReq);
    expect(loginRedirect.status).toBe(307);
    const location = new URL(loginRedirect.headers.get('location')!);
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('callbackUrl')).toBe(
      '/import?i=Mleko~2~l~Nabia%C5%82&i=Chleb~1~szt~Pieczywo',
    );

    // Once logged in, visiting that /login?callbackUrl=... URL sends the user back to /import?i=...
    const authReq = new NextRequest(location.toString()) as NextRequest & {
      auth: unknown;
    };
    authReq.auth = { user: { id: userId } };

    const backRedirect = handler(authReq);
    expect(backRedirect.status).toBe(307);
    expect(backRedirect.headers.get('location')).toBe(deepLink);

    // Empty callbackUrl falls back to `next`
    const nextReq = new NextRequest(
      `http://localhost:3000/login?callbackUrl=&next=${encodeURIComponent('/import?i=Mas%C5%82o')}`,
    ) as NextRequest & { auth: unknown };
    nextReq.auth = { user: { id: userId } };
    const nextRedirect = handler(nextReq);
    expect(nextRedirect.headers.get('location')).toBe(
      'http://localhost:3000/import?i=Mas%C5%82o',
    );
  });

  it('redirects back to callbackUrl after credential login and preserves it through onboarding', async () => {
    const callbackUrl = '/import?i=Mleko~2~l~Nabia%C5%82&i=Chleb~1~szt';
    const formData = new FormData();
    formData.set('email', 'jan@example.com');
    formData.set('password', 'haslo123');
    formData.set('callbackUrl', callbackUrl);

    await expect(login({ error: null }, formData)).rejects.toThrow(
      `REDIRECT ${callbackUrl}`,
    );

    // External callbackUrl is ignored and falls back to /
    const evilFormData = new FormData();
    evilFormData.set('email', 'jan@example.com');
    evilFormData.set('password', 'haslo123');
    evilFormData.set('callbackUrl', 'https://evil.com/phish');

    await expect(login({ error: null }, evilFormData)).rejects.toThrow(
      'REDIRECT /',
    );

    // User without a family carries callbackUrl into /onboarding
    await createUser(null, { email: 'nowy@example.com' });
    const noFamilyForm = new FormData();
    noFamilyForm.set('email', 'nowy@example.com');
    noFamilyForm.set('password', 'haslo123');
    noFamilyForm.set('callbackUrl', callbackUrl);

    await expect(login({ error: null }, noFamilyForm)).rejects.toThrow(
      `REDIRECT /onboarding?callbackUrl=${encodeURIComponent(callbackUrl)}`,
    );

    // Registering a brand-new user also preserves callbackUrl into /onboarding
    const regForm = new FormData();
    regForm.set('email', 'kasia@example.com');
    regForm.set('password', 'haslo123');
    regForm.set('confirmPassword', 'haslo123');
    regForm.set('callbackUrl', callbackUrl);

    await expect(register({ error: null }, regForm)).rejects.toThrow(
      `REDIRECT /onboarding?callbackUrl=${encodeURIComponent(callbackUrl)}`,
    );
  });
});
