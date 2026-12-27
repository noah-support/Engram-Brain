/** Allows a number of calls for each key in each window. Kept in memory, for each server. */
export function rateLimit(max: number, windowMs: number, now = Date.now) {
  let calls = new Map<string, number>();
  let start = now();
  return (key: string): boolean => {
    if (now() - start >= windowMs) {
      calls = new Map();
      start = now();
    }
    const n = (calls.get(key) ?? 0) + 1;
    calls.set(key, n);
    return n <= max;
  };
}
