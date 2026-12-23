import { NextResponse } from 'next/server';
import { getCurrentUserId } from '@/lib/auth';
import { getProductCatalog } from '@/lib/shopping/product-search';

export const dynamic = 'force-dynamic';

/**
 * The whole product catalog visible to the user. The client downloads it once
 * and searches it locally, so typing never waits for the network.
 */
export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) {
    return NextResponse.json({ products: [] }, { status: 401 });
  }

  try {
    const products = await getProductCatalog(userId);
    return NextResponse.json(
      { products },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('[api/products/catalog] failed:', error);
    return NextResponse.json({ products: [] }, { status: 500 });
  }
}
