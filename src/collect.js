import { TOOLS, EVENT_TYPES, json, dayManaus, sha256Hex, deviceFromUA, sameOrigin } from './util.js';

const MAX_BODY = 4096, MAX_BATCH = 20;
const bucket = new Map(); // limite por isolate (melhor esforço)
// Sem o segredo VISITOR_SALT configurado, usa um sal aleatório que só existe na memória deste isolate:
// nada previsível no código, então o identificador de visitante não pode ser revertido por força bruta.
let fallbackSalt = null; // gerado na primeira requisição: o Workers não permite valores aleatórios no escopo global

// Teto diário global de eventos (proteção contra encher o banco). Valor padrão: 20.000 por dia (fuso de Manaus).
// Ajustável pela variável MAX_EVENTS_PER_DAY (mínimo 100). A contagem vem do banco e fica em cache por 60 s
// em cada isolate; entre isolates o teto pode ser ultrapassado por pouco, o que é aceitável para este fim.
const capCache = { day: '', n: 0, at: 0 };
async function eventsToday(env, day, now) {
  if (capCache.day !== day || now - capCache.at > 60) {
    const r = await env.DB.prepare('SELECT COUNT(*) AS c FROM events WHERE day = ?').bind(day).first();
    capCache.day = day; capCache.n = (r && r.c) || 0; capCache.at = now;
  }
  return capCache.n;
}

function limited(key, now) {
  const w = bucket.get(key);
  if (!w || now - w.s > 60) { bucket.set(key, { s: now, n: 1 }); if (bucket.size > 5000) bucket.clear(); return false; }
  return ++w.n > 30;
}

export async function handleCollect(request, env, ctx) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  if (env.TELEMETRY === 'off') return json({ t: 0 });
  if (!sameOrigin(request)) return json({ ok: false }, 403);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ ok: false }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: false }, 400); }
  const list = Array.isArray(body?.e) ? body.e.slice(0, MAX_BATCH) : [];
  const now = Math.floor(Date.now() / 1000);
  const day = dayManaus(now);
  const ua = request.headers.get('user-agent') || '';
  const ip = request.headers.get('cf-connecting-ip') || '';
  const visitor = (await sha256Hex(`${ip}|${ua}|${day}|${env.VISITOR_SALT || (fallbackSalt ??= crypto.randomUUID())}`)).slice(0, 16);
  if (limited(visitor, now)) return json({ ok: false }, 429);
  const country = (request.cf && request.cf.country) || null;
  const device = deviceFromUA(ua);

  const rows = [];
  for (const ev of list) {
    if (!ev || !EVENT_TYPES.includes(ev.t)) continue;
    const tool = ev.k == null ? null : String(ev.k);
    if (tool !== null && !TOOLS.includes(tool)) continue;
    let val = Number.isFinite(ev.v) ? Math.max(0, Math.min(600000, Math.round(ev.v))) : null;
    rows.push([now, day, ev.t, tool, visitor, country, device, val]);
  }
  if (rows.length) {
    const cap = Math.max(100, parseInt(env.MAX_EVENTS_PER_DAY || '20000', 10) || 20000);
    const room = cap - await eventsToday(env, day, now);
    if (room <= 0) return json({ ok: false, error: 'limite_diario' }, 429, { 'retry-after': '3600' });
    if (rows.length > room) rows.length = room;
    capCache.n += rows.length;
    const stmt = env.DB.prepare('INSERT INTO events (ts,day,type,tool,visitor,country,device,val) VALUES (?,?,?,?,?,?,?,?)');
    await env.DB.batch(rows.map(r => stmt.bind(...r)));
  }
  if (Math.random() < 0.01) {
    const days = Math.max(7, parseInt(env.RETENTION_DAYS || '90', 10));
    ctx.waitUntil(env.DB.prepare('DELETE FROM events WHERE ts < ?').bind(now - days * 86400).run());
  }
  return json({ ok: true, n: rows.length });
}
