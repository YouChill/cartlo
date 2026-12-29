import type { SQL } from 'drizzle-orm';
import { db } from '@/lib/db';

type Rows = Record<string, unknown>[];

/**
 * Run statements in one transaction: all of them take effect, or none.
 *
 * The HTTP driver can't hold a transaction open between queries, so the list
 * is fixed up front and conditions belong in the SQL. Each statement sees what
 * others committed before it started, so start with one that locks the row the
 * conditions depend on.
 */
export async function atomically(statements: [SQL, ...SQL[]]): Promise<Rows[]> {
  const [first, ...rest] = statements;
  const results = await db.batch([
    db.execute(first),
    ...rest.map((statement) => db.execute(statement)),
  ]);
  return results.map((result) => result.rows as Rows);
}
