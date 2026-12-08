import crypto from 'node:crypto';
import { createSandbox, check, summary } from './lib.mjs';
// Sandbox temporária com banco D1 próprio (veja tests/lib.mjs). Sem VISITOR_SALT de propósito.
const sb = createSandbox(); sb.migrate();
const w = await sb.startWorker();
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
try {
  for (const p of ['/', '/AgroPainel.html', '/GestaoRural.html', '/manifest.webmanifest']) {
    const r = await fetch(w.base + p); await r.arrayBuffer();
    const h = r.headers;
    check(`${p}: cabeçalhos de segurança presentes`, r.status === 200 && h.get('x-content-type-options') === 'nosniff' && h.get('x-frame-options') === 'DENY' && h.get('referrer-policy') === 'same-origin' && /camera=\(\)/.test(h.get('permissions-policy') || '') && /geolocation=\(\)/.test(h.get('permissions-policy') || ''), JSON.stringify([...h]));
  }
  const ra = await fetch(w.base + '/admin/'); await ra.text();
  check('/admin/ mantém a CSP restritiva', /script-src 'self'/.test(ra.headers.get('content-security-policy') || ''));

  const ua = 'teste-sem-sal';
  const post = () => fetch(w.base + '/api/collect', { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': ua }, body: JSON.stringify({ e: [{ t: 'view' }] }) });
  const r1 = await post(), r2 = await post();
  check('coleta funciona sem VISITOR_SALT', r1.status === 200 && r2.status === 200);
  const rows = sb.d1('SELECT visitor FROM events', true);
  const day = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
  const guess = ['', '127.0.0.1', '::1', '::ffff:127.0.0.1'].map(ip => sha(`${ip}|${ua}|${day}|dev-salt`));
  check('visitante é hash de 16 hex e estável no mesmo isolate', rows.length === 2 && rows.every(x => /^[0-9a-f]{16}$/.test(x.visitor)) && rows[0].visitor === rows[1].visitor);
  check('hash NÃO bate com o sal antigo previsível ("dev-salt")', rows.every(x => !guess.includes(x.visitor)));
} finally { await w.stop(); await sb.cleanup(); }
process.exit(summary() ? 1 : 0);
