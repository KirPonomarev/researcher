import { sha } from '../scripts/workspace-primitives.mjs';
import { ServiceError } from './transport.mjs';

const clean = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
const prose = value => clean(value).replace(/(?:https?:\/\/|www\.)\S+/giu, '[ссылка удалена]');
const strings = value => Array.isArray(value) ? value.map(prose).filter(Boolean) : [];
const invalid = () => { throw new ServiceError('DeepSeek', 'неподтверждённый формат'); };

function canonical(address) {
  try {
    const url = new URL(address);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !url.hostname.includes('.') || /(?:\.local|\.onion|\.internal|\.localhost|\.\d+)$/i.test(url.hostname)) return;
    url.hash = '';
    // A publisher may return an authentication redirect on the article path.
    // Keep ordinary identifiers (including standalone ?code=...) intact.
    if (url.searchParams.get('error') === 'cookies_not_supported') {
      for (const key of ['code','state','error','error_description']) url.searchParams.delete(key);
    }
    for (const key of [...url.searchParams.keys()]) if (/^utm_|^(fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return; }
}

const planPrompt = 'Подготовь план проверки запроса. Для уточнения используй контекст предыдущего отчёта. ' +
  'Верни {"question":"точный вопрос","queries":["поисковые фразы для первичного источника и независимой проверки"],' +
  '"mode":"check","watch":false}. mode=deep для углублённого исследования, search для быстрого поиска, chat для ' +
  'свободного разговора без проверки, иначе check. watch=true только при прямой просьбе следить за темой.';
const finalPrompt = 'Составь редакционную сводку. Сопоставь первичные источники, даты и возражения. ' +
  'Копии одной публикации не являются независимыми подтверждениями. Используй только переданные документы. ' +
  'Каждый фактический вывод снабди дословной цитатой из text (минимум 12 символов, на языке источника) и номером id. ' +
  'Не приписывай причины корреляциям. Не пиши ссылки в тексте. Для наблюдения сравни с предыдущей версией. ' +
  'Если изменились только формулировки, источники перепечатали старый факт или нет новых доказательств, changed=false. ' +
  'В summary дай прямой ответ и главное ограничение в 2–3 коротких предложениях. Подробности вынеси в claims и gaps. ' +
  'Верни {"summary":"краткий вывод и границы","claims":[{"claim":"проверяемый факт","id":1,"quote":"точная цитата"}],' +
  '"gaps":["что не установлено"],"changed":true,"delta":"что изменилось"}.';

export function verifyReport(answer, documents) {
  if (!clean(answer?.summary) || !Array.isArray(answer.claims) || !Array.isArray(answer.gaps)) invalid();
  const claims = answer.claims.map(item => {
    const doc = documents.find(d => d.id === item?.id);
    const quote = clean(item?.quote);
    if (!doc || !clean(item.claim) || quote.length < 12 || !clean(doc.text).includes(quote)) invalid();
    return { claim:prose(item.claim), quote, url:doc.url, title:doc.title, date:doc.date, digest:doc.digest };
  });
  const gaps = strings(answer.gaps);
  if (!claims.length) return { summary:'Не найдено проверяемых цитат. Вывод отложен.', claims, gaps, changed:false, delta:'' };
  return { summary:prose(answer.summary), claims, gaps, changed:answer.changed === true, delta:prose(answer.delta) };
}

async function sources(queries, question, ds, memo, signal) {
  const links = new Map();
  for (const match of question.match(/https?:\/\/[^\s<>]+/giu) ?? []) {
    const url = canonical(match);
    if (url) links.set(url, {});
  }
  for (const query of queries) {
    const rows = await memo('search/' + sha(query), () => ds.search(query, signal));
    for (const row of rows) {
      const url = canonical(row?.url);
      if (url && (!links.has(url) || !links.get(url).content)) links.set(url, row);
    }
  }
  const documents = [];
  const seen = new Set();
  for (const [url, row] of links) {
    signal?.throwIfAborted();
    let page = row;
    if (!clean(page.content)) {
      try { page = await memo('fetch/' + sha(url), () => ds.page(url, signal)); }
      catch (error) {
        if (error instanceof ServiceError && / · (400|403|404|422)$/.test(error.message)) continue;
        throw error;
      }
    }
    const content = clean(page.content);
    const digest = sha(content);
    if (content.length < 12 || seen.has(digest)) continue;
    seen.add(digest);
    // Keep an explicit address and hash for each bounded passage in the model context.
    documents.push({ id:documents.length + 1, title:prose(page.title || row.title) || new URL(url).hostname,
      url, date:clean(row.date), text:content.slice(0, 9000), digest });
  }
  return documents;
}

const needsReview = kind => kind === 'deep' || kind === 'challenge';

export async function research({ query, kind, prior, previous, ds, signal, memo, day }) {
  // Auto starts at high. Once the planner chooses deep, all three readers,
  // the arbiter and any citation repair use max. Explicit deep runs start there.
  const ask = (role, prompt, context) => memo(role, () =>
    ds.reason(prompt, context, signal, needsReview(kind) ? 'max' : 'high'));
  const plan = kind === 'chat' ? null : await ask('plan', planPrompt, { query, prior, kind, day });
  if (kind === 'auto') kind = ['chat','deep','search'].includes(plan.mode) && !plan.watch ? plan.mode : 'check';
  if (kind === 'chat') {
    const reply = await ask('chat','Отвечай по существу в формате {"answer":"текст"}. Укажи, что веб-проверки не было.',
      { query, prior });
    if (!clean(reply.answer)) invalid();
    return { summary:reply.answer.trim(), question:query, claims:[], gaps:[], chat:true };
  }
  if (!clean(plan.question)) invalid();
  const question = clean(plan.question);
  const queries = [...new Set(strings(plan.queries).filter(q => q.length <= 10000))].slice(0, kind === 'search' ? 1 : 3);
  if (!queries.length) queries.push(question.slice(0, 10000));
  const documents = await sources(queries, query, ds, memo, signal);
  const signature = sha(documents.map(d => d.digest).sort().join(','));
  if (previous?.signature === signature) return { ...previous, changed:false };
  const meta = { question, signature, queries, date:day, suggestWatch:plan.watch === true };
  if (!documents.length) return { ...meta, summary:'Поиск не дал доступных первоисточников. Вывод отложен.',
    claims:[], gaps:['Проверьте формулировку или пришлите ссылку.'], changed:false };
  const context = { question, day, documents };
  const reviews = {};
  if (needsReview(kind)) {
    // Each reader sees the sources, never the other reader's draft.
    for (const [role, prompt] of [
      ['researcher','Выдели аргументы за, их ограничения и первоисточники.'],
      ['skeptic','Найди опровержения и конкурирующие объяснения.'],
      ['method','Оцени методику, даты, независимость и происхождение источников.']
    ]) {
      const review = await ask(role, prompt + ' Верни JSON {"notes":["замечания"]}.', context);
      if (!Array.isArray(review.notes)) invalid();
      reviews[role] = strings(review.notes);
    }
  }
  const args = { ...context, reviews, previous:previous && { summary:previous.summary, claims:previous.claims }, prior,
    goal:kind === 'challenge' ? 'Проверь сильнейшие возражения к предыдущему отчёту' : 'Проверь тезис' };
  let report;
  for (const step of ['verdict','repair']) {
    const raw = await ask(step, finalPrompt + (step === 'repair' ? ' Исправь цитаты. Удали факты без точного фрагмента.' : ''), args);
    try { report = verifyReport(raw, documents); break; }
    catch (error) { if (step === 'repair') throw new ServiceError('DeepSeek', 'проверка цитат', true); }
  }
  const known = new Set(previous?.seen ?? []);
  const fingerprints = report.claims.map(c => sha(c.quote.toLowerCase()));
  const novel = fingerprints.some(key => !known.has(key));
  const changed = !previous || (novel && (!previous.claims.length || (report.changed && !!report.delta)));
  return { ...meta, ...report, reviews, changed, seen:[...new Set([...known, ...fingerprints])] };
}

// All renderers must agree on source numbering, including for saved revisions.
export function evidenceIndex(claims) {
  const citations = new Map();
  const findings = [];
  for (const c of claims) {
    const url = canonical(c.url);
    if (!url) continue;
    if (!citations.has(url)) citations.set(url, {
      number:citations.size + 1, label:c.title + (c.date ? ' · ' + c.date.slice(0,10) : '')
    });
    findings.push({ number:citations.get(url).number, claim:c.claim, quote:c.quote, digest:c.digest });
  }
  return { findings, citations };
}

export function formatReport(result, full = false, { inline = false } = {}) {
  if (result.chat) return 'Диалог без веб-проверки\n\n' + result.summary;
  const lines = [result.question, '', result.summary];
  if (result.delta && result.changed) lines.push('', 'Изменения', result.delta);
  const { findings, citations } = evidenceIndex(result.claims);
  if (findings.length) lines.push('', 'Основания');
  for (const c of findings) {
    lines.push('[' + c.number + '] ' + c.claim);
    if (full) {
      lines.push('«' + c.quote + '»');
      if (!inline) lines.push('SHA-256 нормализованного текста · ' + c.digest);
      lines.push('');
    }
  }
  if (citations.size) lines.push('', 'Источники');
  for (const [url, source] of citations) lines.push('[' + source.number + '] ' + source.label, url);
  if (result.gaps.length) lines.push('', 'Открытые вопросы', ...result.gaps.map(gap => '• ' + gap));
  if (full) {
    lines.push('', 'Поиск · ' + result.date, ...result.queries);
    for (const [role,title] of [['researcher','Анализ'],['skeptic','Критика'],['method','Методология']]) {
      if (result.reviews?.[role]) lines.push('', title, ...result.reviews[role]);
    }
  }
  return lines.join('\n');
}
