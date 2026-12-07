import crypto from 'node:crypto';
import http from 'node:http';
import { createSandbox, check, summary } from './lib.mjs';
import { pickPtax, AUTO_SOURCE } from '../src/ptax.js';

// 1) Escolha da cotação (função pura)
const row = (dt, v, tipo) => ({ dataHoraCotacao: dt + '.000', cotacaoVenda: v, cotacaoCompra: v - 0.01, tipoBoletim: tipo });
let p = pickPtax([row('2026-12-03 10:00:00', 5.40, 'Abertura'), row('2026-12-04 10:00:00', 5.41, 'Abertura'), row('2026-12-04 13:00:00', 5.4567, 'Fechamento'), row('2026-12-04 11:00:00', 5.42, 'Intermediário')]);
check('pickPtax: último dia, boletim Fechamento, 4 casas', p && p.date === '2026-12-04' && p.value === 5.4567, JSON.stringify(p));
p = pickPtax([row('2026-12-04 10:00:00', 5.41, 'Abertura'), row('2026-12-04 11:00:00', 5.42, 'Intermediário')]);
check('pickPtax: sem Fechamento usa o boletim mais tardio do dia', p && p.value === 5.42);
check('pickPtax: lista vazia ou inválida → null', pickPtax([]) === null && pickPtax(null) === null && pickPtax([{ foo: 1 }]) === null);
check('pickPtax: valor fora da faixa é ignorado', pickPtax([row('2026-12-04 13:00:00', 0, 'Fechamento'), row('2026-12-04 13:00:00', 5000, 'Fechamento'), { dataHoraCotacao: '2026-12-04 13:00:00.000', cotacaoVenda: '5,4', tipoBoletim: 'Fechamento' }]) === null);

// 2) Integração: Worker de teste + servidor simulado do Banco Central
const sb = createSandbox(); sb.migrate();
const now = Math.floor(Date.now() / 1000);
const day = o => new Date((now - 4 * 3600 + o * 86400) * 1000).toISOString().slice(0, 10);
let mode = 'ok', rows = [], hits = [], lastUrl = '';
const mock = http.createServer((req, res) => {
  hits.push(req.url); lastUrl = req.url;
  if (mode === 'erro') { res.writeHead(500); return res.end('falhou'); }
  if (mode === 'lixo') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"value":"nada"}'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ value: rows }));
});
await new Promise(r => mock.listen(0, r));
const MP = mock.address().port;
const tok = crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(tok).digest('hex');
sb.writeVars({ ADMIN_EMAIL: 'julio@example.com', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', VISITOR_SALT: 't', BCB_PTAX_URL: `http://localhost:${MP}/ptax` });
sb.d1(`INSERT INTO sessions (token_hash,email,created,last_seen,expires) VALUES ('${hash}','julio@example.com',${now},${now},${now + 3600})`);
const w = await sb.startWorker();
const cookie = '__Host-ap_session=' + tok;
const refresh = (hdr = {}) => fetch(w.base + '/api/admin/quotes/refresh', { method: 'POST', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel', ...hdr } });
const dolar = async () => ((await (await fetch(w.base + '/api/cotacoes')).json()).quotes || []).find(q => q.item === 'dolar');
const postManual = body => fetch(w.base + '/api/admin/quotes', { method: 'POST', headers: { cookie, origin: w.base, 'x-requested-with': 'agropainel', 'content-type': 'application/json' }, body: JSON.stringify(body) });
try {
  check('refresh sem sessão → 401', (await fetch(w.base + '/api/admin/quotes/refresh', { method: 'POST', headers: { origin: w.base, 'x-requested-with': 'agropainel' } })).status === 401);
  check('refresh sem x-requested-with → 403', (await refresh({ 'x-requested-with': '' })).status === 403);
  check('refresh por GET → 405', (await fetch(w.base + '/api/admin/quotes/refresh', { headers: { cookie } })).status === 405);
  check('nada foi buscado nas tentativas recusadas', hits.length === 0);

  rows = [row(day(-1) + ' 10:00:00', 5.30, 'Abertura'), row(day(-1) + ' 13:00:00', 5.3123, 'Fechamento'), row(day(-3) + ' 13:00:00', 5.20, 'Fechamento')];
  let r = await refresh(), j = await r.json();
  check('refresh busca e grava o dólar', r.status === 200 && j.ok && j.result.ok && j.result.value === 5.3123 && j.result.date === day(-1), JSON.stringify(j));
  check('URL pede USD, formato MM-DD-AAAA e json', /moeda'?='USD'/.test(decodeURIComponent(lastUrl)) && /dataInicial.*\d{2}-\d{2}-\d{4}/.test(decodeURIComponent(lastUrl)) && /format=json/.test(decodeURIComponent(lastUrl)), decodeURIComponent(lastUrl));
  let d = await dolar();
  check('home pública mostra o dólar do Banco Central com data e fonte', d && d.value === 5.3123 && d.source === AUTO_SOURCE && d.date === day(-1) && d.unit === 'R$', JSON.stringify(d));

  mode = 'erro'; r = await refresh(); j = await r.json();
  check('API fora do ar: resposta ok:false e valor anterior mantido', r.status === 200 && j.result.ok === false && (await dolar()).value === 5.3123, JSON.stringify(j));
  mode = 'lixo'; j = await (await refresh()).json();
  check('resposta inválida: nada muda', j.result.ok === false && (await dolar()).value === 5.3123);
  const audit = sb.d1("SELECT detail FROM audit_log WHERE action='quote_auto_fail'", true);
  check('falhas ficam no registro de auditoria', audit.length === 2 && audit.some(a => /http_500/.test(a.detail)), JSON.stringify(audit));

  mode = 'ok'; rows = [row(day(0) + ' 13:00:00', 5.4, 'Fechamento')];
  j = await (await refresh()).json();
  check('valor novo e mais recente substitui o automático anterior', j.result.ok && (await dolar()).value === 5.4 && (await dolar()).date === day(0));

  await postManual({ item: 'dolar', value: 5.55, unit: 'R$', date: day(0), source: 'Meu banco' });
  rows = [row(day(0) + ' 13:00:00', 5.4, 'Fechamento')];
  j = await (await refresh()).json();
  d = await dolar();
  check('valor manual da mesma data NÃO é sobrescrito', j.result.skipped === 'valor_manual_mais_recente' && d.value === 5.55 && d.source === 'Meu banco', JSON.stringify(j));

  await postManual({ item: 'dolar', value: 5.0, unit: 'R$', date: day(-5), source: 'Meu banco' });
  rows = [row(day(-1) + ' 13:00:00', 5.31, 'Fechamento')];
  j = await (await refresh()).json();
  d = await dolar();
  check('valor manual mais antigo é substituído pelo oficial mais novo', j.result.ok && !j.result.skipped && d.value === 5.31 && d.source === AUTO_SOURCE, JSON.stringify(d));
  check('cotações de outros itens não são tocadas', !(await (await fetch(w.base + '/api/cotacoes')).json()).quotes.some(q => q.item !== 'dolar'));
} finally { await w.stop(); mock.close(); await sb.cleanup(); }
process.exit(summary() ? 1 : 0);
