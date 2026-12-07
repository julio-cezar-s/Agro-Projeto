import crypto from 'node:crypto';
import { createSandbox, check, summary } from './lib.mjs';
// Sandbox temporária: banco D1 e .dev.vars próprios; o projeto real não é tocado (veja tests/lib.mjs).
const sb = createSandbox(); sb.migrate();
const now = Math.floor(Date.now() / 1000);
const tok = crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(tok).digest('hex');
sb.writeVars({ ADMIN_EMAIL: 'julio@example.com', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', VISITOR_SALT: 't' });
sb.d1(`INSERT INTO sessions (token_hash,email,created,last_seen,expires) VALUES ('${hash}','julio@example.com',${now},${now},${now + 3600})`);
const w = await sb.startWorker();
const cookie = '__Host-ap_session=' + tok;
const dayManaus = o => new Date((now - 4 * 3600 + o * 86400) * 1000).toISOString().slice(0, 10);
const post = (body, hdr = {}) => fetch(w.base + '/api/admin/quotes', { method: 'POST', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel', 'content-type': 'application/json', ...hdr }, body: JSON.stringify(body) });
const ok = { item: 'soja', value: 123.456, unit: 'R$/saca', date: dayManaus(0), source: 'CEPEA/ESALQ', praca: 'Rondônia' };
try {
  let r = await fetch(w.base + '/api/cotacoes'), j = await r.json();
  check('público vazio: 200 e lista vazia', r.status === 200 && j.ok && Array.isArray(j.quotes) && j.quotes.length === 0);
  check('público: cache curto e sem dados sensíveis', /max-age=300/.test(r.headers.get('cache-control') || '') && r.headers.get('x-content-type-options') === 'nosniff');
  check('público: só aceita GET', (await fetch(w.base + '/api/cotacoes', { method: 'POST' })).status === 405);

  check('admin sem sessão (GET) → 401', (await fetch(w.base + '/api/admin/quotes')).status === 401);
  check('admin sem sessão (POST) → 401 ou 403', [401, 403].includes((await fetch(w.base + '/api/admin/quotes', { method: 'POST', headers: { origin: w.base, 'x-requested-with': 'agropainel' }, body: '{}' })).status));
  check('admin com cookie forjado → 401', (await fetch(w.base + '/api/admin/quotes', { headers: { cookie: '__Host-ap_session=zzzz' } })).status === 401);
  check('POST sem cabeçalho x-requested-with → 403', (await post(ok, { 'x-requested-with': '' })).status === 403);
  check('POST com origem de outro site → 403', (await post(ok, { origin: 'https://evil.example' })).status === 403);
  check('DELETE sem x-requested-with → 403', (await fetch(w.base + '/api/admin/quotes?item=soja', { method: 'DELETE', headers: { cookie, origin: w.base } })).status === 403);

  r = await post(ok); j = await r.json();
  check('grava cotação válida', r.status === 200 && j.ok);
  j = await (await fetch(w.base + '/api/cotacoes')).json();
  const q = j.quotes[0] || {};
  check('público mostra o item gravado, com data e fonte', j.quotes.length === 1 && q.item === 'soja' && q.label === 'Soja' && q.date === ok.date && q.source === 'CEPEA/ESALQ' && q.praca === 'Rondônia');
  check('valor arredondado a 2 casas', q.value === 123.46, String(q.value));

  r = await post({ ...ok, value: 130 }); await r.text();
  j = await (await fetch(w.base + '/api/cotacoes')).json();
  check('gravar o mesmo item substitui (sem duplicar)', j.quotes.length === 1 && j.quotes[0].value === 130);

  await post({ item: 'dolar', value: 5.5, unit: 'R$', date: dayManaus(0), source: 'Banco Central' });
  await post({ item: 'boi-gordo', value: 300, unit: 'R$/@', date: dayManaus(0), source: 'CEPEA' });
  j = await (await fetch(w.base + '/api/cotacoes')).json();
  check('ordem fixa: dólar, boi gordo, soja', j.quotes.map(x => x.item).join() === 'dolar,boi-gordo,soja', j.quotes.map(x => x.item).join());

  const bad = async (name, patch, code) => { const rr = await post({ ...ok, ...patch }); const jj = await rr.json(); check(name, rr.status === 400 && jj.error === code, rr.status + ' ' + jj.error); };
  await bad('item fora da lista → 400', { item: 'ouro' }, 'item_invalido');
  await bad('valor zero → 400', { value: 0 }, 'valor_invalido');
  await bad('valor negativo → 400', { value: -5 }, 'valor_invalido');
  await bad('valor em texto → 400', { value: '12' }, 'valor_invalido');
  await bad('valor absurdo → 400', { value: 1e9 }, 'valor_invalido');
  await bad('unidade errada para o item → 400', { unit: 'R$/@' }, 'unidade_invalida');
  await bad('data inexistente → 400', { date: '2026-02-31' }, 'data_invalida');
  await bad('data em formato errado → 400', { date: '07/12/2026' }, 'data_invalida');
  await bad('data no futuro distante → 400', { date: dayManaus(30) }, 'data_invalida');
  await bad('fonte vazia → 400', { source: '   ' }, 'fonte_obrigatoria');
  check('JSON inválido → 400', (await fetch(w.base + '/api/admin/quotes', { method: 'POST', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel' }, body: '{nao' })).status === 400);
  check('corpo grande demais → 413', (await post({ ...ok, source: 'a'.repeat(3000) })).status === 413);

  await post({ ...ok, item: 'milho', source: '<img src=x onerror=alert(1)>Fonte', praca: '<b>X</b>' });
  j = await (await fetch(w.base + '/api/cotacoes')).json();
  const m = j.quotes.find(x => x.item === 'milho') || {};
  check('caracteres < e > são removidos da fonte e da praça', m.source && !/[<>]/.test(m.source) && !/[<>]/.test(m.praca || ''), JSON.stringify(m));

  r = await fetch(w.base + '/api/admin/quotes', { headers: { cookie } }); j = await r.json();
  check('admin lista itens e cotações', r.status === 200 && j.items.soja.units[0] === 'R$/saca' && j.quotes.length === 4);

  check('DELETE de item inválido → 400', (await fetch(w.base + '/api/admin/quotes?item=ouro', { method: 'DELETE', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel' } })).status === 400);
  r = await fetch(w.base + '/api/admin/quotes?item=soja', { method: 'DELETE', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel' } });
  j = await (await fetch(w.base + '/api/cotacoes')).json();
  check('DELETE remove o item', r.status === 200 && !j.quotes.some(x => x.item === 'soja'));

  const audit = sb.d1("SELECT action FROM audit_log WHERE action LIKE 'quote_%'", true);
  check('alterações ficam no registro de auditoria', audit.some(a => a.action === 'quote_set') && audit.some(a => a.action === 'quote_delete'));

  const home = await (await fetch(w.base + '/')).text();
  check('home tem a seção de cotações (oculta por padrão)', /id="cotacoes"[^>]*hidden/.test(home) && home.includes('/api/cotacoes'));
  r = await fetch(w.base + '/admin/admin.js'); const js = await r.text();
  check('admin.js tem o módulo Cotações e continua sem inline no HTML', js.includes("id: 'cotacoes'") && !/<script>[^<]/.test(await (await fetch(w.base + '/admin/')).text()));
} finally { await w.stop(); await sb.cleanup(); }
process.exit(summary() ? 1 : 0);
