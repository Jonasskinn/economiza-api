// Lógica comum: cache, fila e teto diário. Um Limiter por usuário.
const MAX_WAIT = 20000, MAX_BODY = 500000, MAX_ENTRIES = 100;

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

export function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const h = u.hostname.replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (h.startsWith('[') || /^[\d.]+$/.test(h) || !h.includes('.')) return null;
  if (/(^|\.)(localhost|local|internal)$/.test(h)) return null;
  return u;
}

const clamp = (v, def, min, max) => Math.min(max, Math.max(min, Number.isFinite(+v) ? Math.floor(+v) : def));

async function hash(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export class Limiter {
  constructor(store, { fetcher = (u, o) => fetch(u, o), guard = async () => true } = {}) {
    this.store = store; this.fetcher = fetcher; this.guard = guard;
    this.cache = new Map(); this.pending = new Map(); this.next = 0; this.pausedUntil = 0;
  }

  async stats() {
    const day = new Date().toISOString().slice(0, 10);
    const s = await this.store.get('stats');
    return s?.day === day ? s : { day, enviadas: 0, economizadas: 0 };
  }

  async count(field) {
    const s = await this.stats(); s[field]++; await this.store.put('stats', s);
  }

  async handle(request) {
    const path = new URL(request.url).pathname;
    if (path === '/stats') {
      const s = await this.stats(), total = s.enviadas + s.economizadas;
      return json({ ...s, economiaPercentual: total ? Math.round(100 * s.economizadas / total) : 0 });
    }
    if (path !== '/call' || request.method !== 'POST') return json({ erro: 'Use POST /call ou GET /stats' }, 404);

    let p;
    try { p = await request.json(); } catch { return json({ erro: 'JSON inválido' }, 400); }
    const url = checkUrl(p?.url);
    if (!url || !(await this.guard(url))) return json({ erro: 'URL não permitida (use https e um domínio público)' }, 400);

    const method = String(p.method || 'GET').toUpperCase();
    const headers = p.headers && typeof p.headers === 'object' ? p.headers : {};
    const ttl = clamp(p.cacheSeconds, 60, 0, 86400);
    const perMinute = clamp(p.perMinute, 30, 1, 600);
    const perDay = clamp(p.perDay, 1000, 1, 100000);
    const body = ['GET', 'HEAD'].includes(method) || p.body == null ? undefined
      : typeof p.body === 'string' ? p.body : JSON.stringify(p.body);

    // Os cabeçalhos entram na chave: quem tem outra credencial não vê o mesmo cache.
    const key = await hash(JSON.stringify([method, url.href, Object.entries(headers).sort()]));
    const hit = this.cache.get(key);
    if (method === 'GET' && ttl && hit && Date.now() - hit.at < ttl * 1000) {
      await this.count('economizadas');
      return new Response(hit.body, { headers: { 'content-type': hit.type, 'x-cache': 'HIT' } });
    }

    const req = { key, url, method, headers, body, ttl, perMinute, perDay };
    if (method !== 'GET' || !ttl) return this.send(req);

    // Pedidos iguais ao mesmo tempo fazem uma única chamada.
    const running = this.pending.get(key);
    if (running) {
      const res = (await running).clone();
      if (res.ok) { await this.count('economizadas'); res.headers.set('x-cache', 'JUNTO'); }
      return res;
    }
    const job = this.send(req).then(async res => {
      // Se o destino falhar ou o limite estourar, devolve a última resposta boa (até 24 h).
      const old = this.cache.get(key);
      if ((res.status === 429 || res.status >= 500) && old && Date.now() - old.at < 86400000)
        return new Response(old.body, { headers: { 'content-type': old.type, 'x-cache': 'ANTIGO' } });
      return res;
    });
    this.pending.set(key, job);
    try { return (await job).clone(); } finally { this.pending.delete(key); }
  }

  async send({ key, url, method, headers, body, ttl, perMinute, perDay }) {
    if ((await this.stats()).enviadas >= perDay) return json({ erro: 'Teto diário atingido' }, 429);

    const now = Date.now();
    const at = Math.max(now, this.next, this.pausedUntil);
    if (at - now > MAX_WAIT)
      return json({ erro: 'Fila cheia, tente depois' }, 429, { 'retry-after': String(Math.ceil((at - now) / 1000)) });
    this.next = at + 60000 / perMinute;
    await this.count('enviadas');
    if (at > now) await new Promise(r => setTimeout(r, at - now));

    let res, text;
    try {
      res = await this.fetcher(url.href, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(15000) });
      text = await res.text();
    } catch {
      return json({ erro: 'A API de destino não respondeu' }, 502);
    }

    const type = res.headers.get('content-type') || 'text/plain';
    const out = { 'content-type': type, 'x-cache': 'MISS' };
    if (res.status === 429) {
      const wait = +res.headers.get('retry-after') || 60;
      this.pausedUntil = Date.now() + wait * 1000;
      out['retry-after'] = String(wait);
    }
    const cc = res.headers.get('cache-control') || '';
    if (method === 'GET' && ttl && res.status === 200 && text.length <= MAX_BODY && !/no-store/.test(cc)) {
      if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, { at: Date.now(), body: text, type });
    }
    return new Response([204, 205, 304].includes(res.status) ? null : text, { status: res.status, headers: out });
  }
}
