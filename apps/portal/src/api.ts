export type Data = any;

export class ApiError extends Error {
  readonly status: number;
  readonly strong: boolean;
  constructor(message: string, status: number, strong = false) {
    super(message);
    this.status = status;
    this.strong = strong;
  }
}

export async function api(method: string, path: string, body?: unknown): Promise<Data> {
  let response: Response;
  try {
    response = await fetch(path.startsWith('/auth/') ? path : `/api${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError('No connection with the server. Check your network and try again.', 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(data.error ?? 'Something went wrong. Try again.', response.status, data.strong);
  return data;
}
export const get = (path: string) => ({
  queryKey: path.split(/[/?]/).filter(Boolean),
  queryFn: () => api('GET', path),
});

/** Every text in the portal goes through here, so that translations can be added later. */
const words: Record<string, string> = {};
export function t(text: string, values: Record<string, string | number> = {}): string {
  return (words[text] ?? text).replace(/\{(\w+)\}/g, (all, k) => String(values[k] ?? all));
}
export const number = (n: number) => n.toLocaleString(document.documentElement.lang);
export function ago(when: string | null | undefined): string {
  if (!when) return t('Never');
  const s = (Date.now() - new Date(when).getTime()) / 1000;
  const f = new Intl.RelativeTimeFormat(document.documentElement.lang, { numeric: 'auto' });
  if (Math.abs(s) < 60) return t('Just now');
  if (Math.abs(s) < 3600) return f.format(-Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return f.format(-Math.round(s / 3600), 'hour');
  if (Math.abs(s) < 60 * 86400) return f.format(-Math.round(s / 86400), 'day');
  return new Date(when).toLocaleDateString(document.documentElement.lang, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}
