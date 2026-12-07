import { json, dayManaus, sameOrigin } from './util.js';
import { requireAdmin } from './auth.js';

// Lista fixa: só estes itens podem ser gravados e publicados.
export const QUOTE_ITEMS = {
  'dolar': { label: 'Dólar', units: ['R$'] },
  'boi-gordo': { label: 'Boi gordo', units: ['R$/@'] },
  'soja': { label: 'Soja', units: ['R$/saca'] },
  'milho': { label: 'Milho', units: ['R$/saca'] },
  'cafe': { label: 'Café', units: ['R$/saca'] },
};
const ORDER = Object.keys(QUOTE_ITEMS);
const MAX_BODY = 2048;

const shape = r => ({
  item: r.item, label: QUOTE_ITEMS[r.item]?.label || r.item, value: r.value, unit: r.unit,
  praca: r.praca || null, date: r.ref_date, source: r.source, updated: r.updated,
});

async function listQuotes(env) {
  const { results } = await env.DB.prepare('SELECT item, value, unit, praca, ref_date, source, updated FROM quotes').all();
  return results.filter(r => QUOTE_ITEMS[r.item]).sort((a, b) => ORDER.indexOf(a.item) - ORDER.indexOf(b.item)).map(shape);
}

function validDate(s, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return s <= dayManaus(now + 86400); // aceita no máximo "amanhã" (fuso de Manaus)
}
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);

// GET público e somente leitura.
export async function handleQuotesPublic(request, env) {
  if (request.method !== 'GET') return json({ ok: false }, 405);
  return json({ ok: true, quotes: await listQuotes(env) }, 200, { 'cache-control': 'public, max-age=300' });
}

// Admin: GET lista, POST grava (cria ou substitui o item), DELETE remove o item (?item=soja).
export async function handleQuotesAdmin(request, env) {
  const a = await requireAdmin(request, env);
  if (a.res) return a.res;
  const now = Math.floor(Date.now() / 1000);

  if (request.method === 'GET') return json({ ok: true, items: QUOTE_ITEMS, quotes: await listQuotes(env) });

  if (request.method === 'DELETE') {
    const item = new URL(request.url).searchParams.get('item');
    if (!QUOTE_ITEMS[item]) return json({ ok: false, error: 'item_invalido' }, 400);
    await env.DB.prepare('DELETE FROM quotes WHERE item=?').bind(item).run();
    await audit(env, 'quote_delete', item, now);
    return json({ ok: true });
  }

  if (request.method !== 'POST') return json({ ok: false }, 405);
  if (!sameOrigin(request)) return json({ ok: false, error: 'csrf' }, 403);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ ok: false, error: 'grande_demais' }, 413);
  let b;
  try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'json' }, 400); }

  const def = QUOTE_ITEMS[b?.item];
  if (!def) return json({ ok: false, error: 'item_invalido' }, 400);
  const value = typeof b.value === 'number' ? b.value : NaN;
  if (!Number.isFinite(value) || value <= 0 || value > 1e6) return json({ ok: false, error: 'valor_invalido' }, 400);
  if (!def.units.includes(b.unit)) return json({ ok: false, error: 'unidade_invalida' }, 400);
  if (!validDate(String(b.date || ''), now)) return json({ ok: false, error: 'data_invalida' }, 400);
  const source = clean(b.source, 80);
  if (!source) return json({ ok: false, error: 'fonte_obrigatoria' }, 400);
  const praca = clean(b.praca, 40) || null;
  const rounded = Math.round(value * 100) / 100;

  await upsertQuote(env, { item: b.item, value: rounded, unit: b.unit, praca, date: b.date, source }, now);
  await audit(env, 'quote_set', b.item, now);
  return json({ ok: true });
}

export async function upsertQuote(env, q, now) {
  await env.DB.prepare(
    'INSERT INTO quotes (item,value,unit,praca,ref_date,source,updated) VALUES (?,?,?,?,?,?,?) ' +
    'ON CONFLICT(item) DO UPDATE SET value=excluded.value, unit=excluded.unit, praca=excluded.praca, ref_date=excluded.ref_date, source=excluded.source, updated=excluded.updated'
  ).bind(q.item, q.value, q.unit, q.praca ?? null, q.date, q.source, now).run();
}

export async function audit(env, action, detail, ts) {
  try { await env.DB.prepare('INSERT INTO audit_log (ts,action,detail) VALUES (?,?,?)').bind(ts, action, detail).run(); } catch {}
}
