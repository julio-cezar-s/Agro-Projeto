import { json, dayManaus } from './util.js';
import { requireAdmin } from './auth.js';
import { upsertQuote, audit } from './quotes.js';

// Dólar automático: PTAX do Banco Central (dados abertos, API Olinda, moeda USD).
// Documentação: https://dadosabertos.bcb.gov.br/dataset/dolar-americano-usd-todos-os-boletins-diarios
export const AUTO_SOURCE = 'Banco Central (PTAX)';
const DEFAULT_URL = 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)';
const WINDOW_DAYS = 8;      // janela curta cobre fim de semana e feriados
const MIN = 0.5, MAX = 100; // faixa de sanidade para R$ por US$

// A API pede datas como MM-DD-AAAA.
const mdy = tsSec => { const d = dayManaus(tsSec); return `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}`; };

// Escolhe a cotação de venda mais recente: do último dia com dados, prefere o boletim "Fechamento";
// sem ele, usa o boletim mais tardio daquele dia. Devolve null se nada servir.
export function pickPtax(rows) {
  const ok = (Array.isArray(rows) ? rows : []).filter(r => r && typeof r.dataHoraCotacao === 'string'
    && /^\d{4}-\d{2}-\d{2}/.test(r.dataHoraCotacao) && Number.isFinite(r.cotacaoVenda) && r.cotacaoVenda >= MIN && r.cotacaoVenda <= MAX);
  if (!ok.length) return null;
  const lastDay = ok.map(r => r.dataHoraCotacao.slice(0, 10)).sort().pop();
  const ofDay = ok.filter(r => r.dataHoraCotacao.slice(0, 10) === lastDay).sort((a, b) => a.dataHoraCotacao.localeCompare(b.dataHoraCotacao));
  const pick = [...ofDay].reverse().find(r => r.tipoBoletim === 'Fechamento') || ofDay[ofDay.length - 1];
  return { value: Math.round(pick.cotacaoVenda * 10000) / 10000, date: lastDay };
}

// Busca e grava o dólar. Nunca lança: em falha mantém o último valor e registra no audit_log.
// Não sobrescreve um valor digitado pelo administrador que seja da mesma data ou mais recente.
export async function refreshDollar(env, now = Math.floor(Date.now() / 1000)) {
  try {
    const base = env.BCB_PTAX_URL || DEFAULT_URL;
    const url = `${base}?%40moeda='USD'&%40dataInicial='${mdy(now - WINDOW_DAYS * 86400)}'&%40dataFinalCotacao='${mdy(now)}'&%24top=100&%24format=json`;
    const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('http_' + r.status);
    const j = await r.json();
    const p = pickPtax(j && j.value);
    if (!p) throw new Error('sem_dados_validos');
    const cur = await env.DB.prepare("SELECT source, ref_date FROM quotes WHERE item='dolar'").first();
    if (cur && cur.source !== AUTO_SOURCE && cur.ref_date >= p.date) return { ok: true, skipped: 'valor_manual_mais_recente', date: p.date };
    await upsertQuote(env, { item: 'dolar', value: p.value, unit: 'R$', praca: null, date: p.date, source: AUTO_SOURCE }, now);
    return { ok: true, date: p.date, value: p.value };
  } catch (e) {
    const reason = String((e && e.message) || 'erro').replace(/[^\w ]/g, '').slice(0, 40);
    await audit(env, 'quote_auto_fail', 'dolar: ' + reason, now);
    return { ok: false, reason };
  }
}

// POST /api/admin/quotes/refresh: roda agora a mesma atualização do agendamento (botão no painel).
export async function handleQuotesRefresh(request, env) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  const a = await requireAdmin(request, env);
  if (a.res) return a.res;
  return json({ ok: true, result: await refreshDollar(env) });
}
