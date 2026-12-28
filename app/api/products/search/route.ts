import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUserId } from '@/lib/auth';
import { rateLimit } from '@/lib/rate-limit';
import { searchProductSuggestionsSemantic } from '@/lib/shopping/product-search';

export const dynamic = 'force-dynamic';

/** Same as the longest product name the API accepts. */
const MAX_QUERY_LENGTH = 100;

/**
 * Semantic (embeddings) top-up for the "add product" autocomplete.
 *
 * Ordinary matching happens in the browser against GET /api/products/catalog;
 * the client calls this only when that came back thin. `exclude` carries the
 * names already on screen.
 */
export async function GET(request: NextRequest) {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ suggestions: [] }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const query = (params.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH);
  if (!query) {
    return NextResponse.json({ suggestions: [] });
  }

  // The client treats a failed top-up as "no extra suggestions".
  if (!(await rateLimit('semanticSearch', userId)).ok) {
    return NextResponse.json({ suggestions: [] }, { status: 429 });
  }

  const exclude = params
    .getAll('exclude')
    .flatMap((value) => value.split('\n'))
    .filter(Boolean);

  try {
    const suggestions = await searchProductSuggestionsSemantic(
      userId,
      query,
      exclude,
    );
    return NextResponse.json(
      { suggestions },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('[api/products/search] failed:', error);
    return NextResponse.json({ suggestions: [] }, { status: 500 });
  }
}
