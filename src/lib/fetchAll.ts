// Supabase silently caps a single select at 1000 rows, and the payments
// table is past that — so anything summing or listing all payments must page
// through until a short page, or the rest are dropped from the totals. The
// query needs a stable, unique .order() or pages can overlap or skip rows.
// Throws on error rather than returning a partial (wrong) result.
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const size = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < size) return out;
  }
}
