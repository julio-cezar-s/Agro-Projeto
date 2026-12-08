import { createSandbox, check, summary } from './lib.mjs';
// Sandbox temporária com banco D1 próprio (veja tests/lib.mjs). Teto mínimo permitido (100) para testar rápido.
const sb = createSandbox(); sb.migrate();
sb.writeVars({ MAX_EVENTS_PER_DAY: '100', VISITOR_SALT: 'teste' });
const w = await sb.startWorker();
const batch = n => ({ e: Array.from({ length: n }, () => ({ t: 'view' })) });
const post = (n, ua = 'cap-teste') => fetch(w.base + '/api/collect', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua }, body: JSON.stringify(batch(n)) });
const total = () => sb.d1('SELECT COUNT(*) AS c FROM events', true)[0].c;
try {
  let ok = 0;
  for (let i = 0; i < 4; i++) { const r = await post(20, 'ua-' + i); const j = await r.json(); if (r.status === 200) ok += j.n; }
  check('aceita eventos até perto do teto', ok === 80 && total() === 80, `ok=${ok} total=${total()}`);
  let r = await post(20, 'ua-5'), j = await r.json();
  check('lote que ultrapassa o teto é cortado ao espaço que sobra', r.status === 200 && j.n === 20 && total() === 100, `${r.status} n=${j.n} total=${total()}`);
  r = await post(5, 'ua-6'); j = await r.json();
  check('depois do teto: 429 com limite_diario e Retry-After', r.status === 429 && j.error === 'limite_diario' && r.headers.get('retry-after') === '3600', `${r.status} ${JSON.stringify(j)}`);
  check('nada além do teto foi gravado', total() === 100);
  r = await fetch(w.base + '/api/collect', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ e: [{ t: 'hack' }] }) }); j = await r.json();
  check('lote sem eventos válidos continua respondendo 200', r.status === 200 && j.n === 0);
} finally { await w.stop(); await sb.cleanup(); }
process.exit(summary() ? 1 : 0);
