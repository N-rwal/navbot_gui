export function previewUrl(name: string): string {
  const encoded = String(name).split('/').map(encodeURIComponent).join('/');
  return '/api/v1/maps/' + encoded + '/preview.png?t=' + Date.now();
}

export function liveMapUrl(): string {
  return '/api/v1/map/live.png?t=' + Date.now();
}

export function missionUrl(name: string, suffix?: string): string {
  return '/api/v1/missions/' + encodeURIComponent(name) +
    (suffix || '');
}

export async function getJSON<T = any>(
  path: string,
): Promise<{ data: T; ms: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  const started = performance.now();
  try {
    const response = await fetch(path, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return { data: await response.json() as T, ms: performance.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendJSON(
  path: string,
  body?: unknown,
  timeoutMs?: number,
  method?: string,
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 15000);
  try {
    const response = await fetch(path, {
      method: method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.detail || ('HTTP ' + response.status));
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
