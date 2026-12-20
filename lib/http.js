// lib/http.js — JSON over HTTP with a timeout. The sibling apps can take a while on a cold start
// (simulations run on demand), so the default wait is generous; one retry covers a cold boot.
async function getJson(url, { method = 'GET', body, timeoutMs = Number(process.env.SCAN_TIMEOUT_MS) || 45000, retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, signal: ctrl.signal, headers: { 'content-type': 'application/json', 'user-agent': 'jarvis-scanner' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      if (!res.ok) { const e = new Error(`${new URL(url).pathname} answered HTTP ${res.status}`); e.status = res.status; throw e; }
      return JSON.parse(text);
    } catch (e) {
      lastErr = e.name === 'AbortError' ? new Error(`${new URL(url).pathname} timed out after ${Math.round(timeoutMs / 1000)}s`) : e;
      if (e.status && e.status < 500) break; // a 4xx won't change on retry
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

module.exports = { getJson };
