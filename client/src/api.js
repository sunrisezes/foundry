const API_ROOT = import.meta.env.VITE_API_URL || '';

export async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const method = (options.method || 'GET').toUpperCase();
  const token = localStorage.getItem('campus-token');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await fetch(`${API_ROOT}/api${path}`, {
        ...options,
        method,
        headers,
        ...(method === 'GET' ? { cache: 'no-store' } : {})
      });
    } catch (error) {
      if (method !== 'GET' || attempt === 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400));
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    if (method === 'GET' && response.status >= 500 && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      continue;
    }
    throw new Error(data.message || `Request failed (${response.status}).`);
  }
  throw new Error('Unable to complete the request.');
}

export function watchMatchUpdates(onUpdate) {
  let controller = new AbortController();
  let retryTimer;
  let retryDelay = 1000;
  let stopped = false;

  const connect = async () => {
    const token = localStorage.getItem('campus-token');
    if (!token || stopped) return;
    try {
      const response = await fetch(`${API_ROOT}/api/matches/events`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: controller.signal
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Match updates were rejected (${response.status}).`);
      }
      if (!response.ok) throw new Error(`Match updates failed (${response.status}).`);
      if (!response.body) throw new Error('The match updates stream is unavailable.');

      retryDelay = 1000;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          const eventLines = block.split(/\r?\n/);
          if (eventLines.includes('event: ready') || eventLines.includes('event: matches-updated')) onUpdate();
        }
      }
      if (!stopped) throw new Error('The match updates stream closed unexpectedly.');
    } catch (error) {
      if (stopped || error.name === 'AbortError') return;
      console.error(`Match updates disconnected: ${error.message}`);
      if (error.message.includes('(401)') || error.message.includes('(403)')) return;
      retryTimer = window.setTimeout(() => {
        controller = new AbortController();
        connect();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    }
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    controller.abort();
  };
}

export function imageUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_ROOT}${path}`;
}
