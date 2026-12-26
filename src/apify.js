// Servidor para Apify (modo Standby) com cobrança por evento.
// Em Standby, o cache e os contadores ficam na memória da execução.
import http from 'node:http';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Actor } from 'apify';
import { Limiter } from './core.js';

await Actor.init();

const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) blocked.addSubnet(ip, bits);
for (const [ip, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10]])
  blocked.addSubnet(ip, bits, 'ipv6');

const guard = async (url) => {
  try {
    const list = await dns.lookup(url.hostname, { all: true });
    return list.length > 0 && list.every(a => !blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'));
  } catch { return false; }
};

const mem = new Map();
const limiter = new Limiter({ get: async k => mem.get(k), put: async (k, v) => mem.set(k, v) }, { guard });
let semSaldo = false;

const send = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};

// Início normal (botão Start ou API de execução): faz um pedido, grava o resultado e termina.
if (process.env.APIFY_META_ORIGIN !== 'STANDBY') {
  const input = (await Actor.getInput()) || {};
  const out = await limiter.handle(new Request('http://x/call', {
    method: 'POST',
    body: JSON.stringify({ url: input.url || 'https://example.com/', method: input.method, headers: input.headers, body: input.body }),
  }));
  const body = await out.text();
  await Actor.pushData({ status: out.status, cache: out.headers.get('x-cache'), body });
  if (out.ok) await Actor.charge({ eventName: 'chamada' });
  // Sai aqui: o servidor abaixo só existe no modo Standby.
  await Actor.exit(`Resposta ${out.status}`);
}

http.createServer(async (req, res) => {
  try {
    if (req.headers['x-apify-container-server-readiness-probe']) return res.end('ok');
    const full = new URL(req.url, 'http://x');
    // Atalho para testar no navegador: GET /call?url=https://...
    const atalho = req.method === 'GET' && full.pathname === '/call' && full.searchParams.has('url');
    const isCall = atalho || (req.method === 'POST' && full.pathname === '/call');
    if (isCall && semSaldo) return send(res, 402, { erro: 'Limite de gasto atingido' });

    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 1e6) return send(res, 413, { erro: 'Pedido grande demais' });
      chunks.push(c);
    }
    const method = atalho ? 'POST' : req.method;
    const body = atalho ? JSON.stringify({ url: full.searchParams.get('url'), cacheSeconds: 300 })
      : ['GET', 'HEAD'].includes(method) ? undefined : Buffer.concat(chunks);
    const out = await limiter.handle(new Request('http://x' + req.url, { method, body }));
    const data = Buffer.from(await out.arrayBuffer());

    // Cobra só as respostas bem-sucedidas de /call.
    if (isCall && out.ok) {
      const r = await Actor.charge({ eventName: 'chamada' });
      if (r.eventChargeLimitReached) {
        semSaldo = true;
        if (r.chargedCount === 0) return send(res, 402, { erro: 'Limite de gasto atingido' });
      }
    }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(data);
  } catch (e) {
    console.error('Erro interno:', e.name);
    if (!res.headersSent) send(res, 500, { erro: 'Erro interno' }); else res.end();
  }
}).listen(process.env.ACTOR_WEB_SERVER_PORT || 3000);
