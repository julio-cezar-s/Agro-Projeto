import { createSandbox, check, summary } from './lib.mjs';
// Página de privacidade: servida, com cabeçalhos, ligada na home e sem recursos externos.
const sb = createSandbox(); sb.migrate();
const w = await sb.startWorker();
try {
  const r = await fetch(w.base + '/privacidade.html'); const html = await r.text();
  check('/privacidade.html responde 200 em HTML', r.status === 200 && /text\/html/.test(r.headers.get('content-type') || ''));
  check('/privacidade.html tem cabeçalhos de segurança', r.headers.get('x-content-type-options') === 'nosniff' && r.headers.get('x-frame-options') === 'DENY');
  check('a página cita 90 dias, Do Not Track e Global Privacy Control', /90 dias/.test(html) && /Do Not Track/.test(html) && /Global Privacy Control/.test(html));
  check('a página não carrega nada de outros sites', !/(src|href)=["']https?:\/\//i.test(html));
  const rh = await fetch(w.base + '/'); const home = await rh.text();
  check('a home tem link para a página de privacidade', /href="privacidade\.html"/.test(home));
} finally { await w.stop(); await sb.cleanup(); }
process.exit(summary() ? 1 : 0);
