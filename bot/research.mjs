import { sha } from '../research-core/storage/primitives.mjs';
import { ServiceError } from './transport.mjs';
import { clean, prose, canonical, collection, visualLeads, compareDocuments, pdfDocument } from './sources.mjs';
import { photoStatus } from './photos.mjs';
import { asksAboutBot, assistantProfile, aboutStyle, aboutAnswer } from './guide.mjs';
import { numberPassages, checkCitations } from './passages.mjs';

const strings = value => Array.isArray(value) ? value.map(prose).filter(Boolean) : [];
const invalid = () => { throw new ServiceError('DeepSeek', 'неподтверждённый формат'); };

const planPrompt = 'Подготовь план проверки запроса. Сохрани задачу и объект исследования пользователя. ' +
  'Это может быть открытый вопрос, расследование, поиск автора, дата, сравнение или проверка гипотезы. ' +
  'Не подменяй вопрос утверждением об отсутствии данных. Учитывай prior, если продолжается обсуждение. ' +
  'При наличии visual фото получено. Это предварительные подсказки, не доказательства. Ищи публикации с этим кадром, ' +
  'используй надписи, детали и архивы. Не ищи инструкции по поиску фото. ' +
  'Предложи разные направления: первичные документы, архивы, научные работы, независимая проверка и конкурирующие версии. ' +
  'Используй язык первоисточника, местные названия и другие языки, когда уместно. Не выдумывай имена, даты и URL. ' +
  'Верни {"question":"короткий вопрос","queries":["до шести разных поисковых фраз, самые важные первыми"],' +
  '"alternatives":["до трёх запасных фраз на случай пустой выдачи"],"academic":"для научных тем короткие публичные термины на английском без личных данных, иначе пусто","mode":"deep","watch":false}. ' +
  'Если нужна проверка, новости, свежие данные или источники, выбирай mode=deep и составь поисковые фразы. ' +
  'watch=true только при прямой просьбе следить за темой.';
const toolPrompt = ' Добавь поле tools — массив из нужных действий. science запускает поиск в Crossref и OpenAlex, ' +
  'для него обязательно задай academic. wayback проверяет архивную копию первой публичной ссылки. ' +
  'Веб-поиск и обход страниц выполняются автоматически. Для scientific=true обязательно подбери научные публикации, ' +
  'для kind=challenge ищи сильнейшие опровержения и конкурирующие объяснения. Запросы формируй по исходной теме, учитывая prior. ' +
  'Термины для внешних каталогов должны быть публичными. Не включай частные данные или содержимое загруженного файла.';
const routePrompt = ' При просьбе что-то сделать сразу выбери режим выполнения, даже если она начинается с «можешь ли ты». ' +
  'Для беседы, объяснения, письма, перевода, редактуры или генерации идей без внешней проверки выбери mode=chat. ' +
  'Если просят только показать уже имеющиеся основания предыдущей сводки и hasReport=true, верни {"mode":"report","read":"sources"}. ' +
  'Для вопроса о ходе именно этой проверки используй read=trace, для доступных следующих шагов read=next. ' +
  'Если просят найти новые данные, это исследование, а не просмотр отчёта. ' +
  'Для проверки возражений выбери mode=challenge. Если без уточнения невозможно понять объект проверки, верни {"mode":"clarify","answer":"один уточняющий вопрос"}. ' +
  'Только если вопрос исключительно о твоих возможностях, верни {"mode":"about","answer":"ответ"}. ';
const finalPrompt = 'Ответь на исходный запрос журналиста. Начни с сути, без повторения вопроса, канцелярита и шаблона «тезис подтверждён». ' +
  'Дай полезный синтез. Отдели установленные факты от версий, объясни расхождения, укажи следующий шаг при нехватке данных. ' +
  'Оцени первичные источники, даты, надёжность и возражения. Копии одной публикации не независимы. ' +
  'Судить можно только по documents. Ни заметки, ни описания, ни поисковая выдача не являются доказательствами. ' +
  'similar указывает на возможные перепечатки. from — переход по ссылке, он не доказывает первенство. ' +
  'OCR может ошибаться. Отделяй утверждения загруженного документа от их независимой проверки. ' +
  'Если два источника противоречат друг другу, укажи оба фрагмента в claims и разъясни расхождение в summary. ' +
  'Каждый фактический вывод в summary должен иметь основание в claims. В начале каждой строки documents.text стоит код ' +
  'фрагмента в квадратных скобках. В passage укажи один такой код без скобок, например D2P5 для пятого фрагмента второго документа. ' +
  'Выбирай только фрагмент, который прямо подтверждает claim. Не переписывай цитату, её подставит программа из оригинала. ' +
  'Не приписывай причины корреляциям. Не пиши ссылки в тексте. ' +
  'Не включай общие инструкции и нерелевантные цитаты. Если по существу нет доказательств, claims должен быть пустым. ' +
  'Только при наличии previous укажи существенное изменение и delta. Повторы и перефразировки не являются изменениями. ' +
  'В summary дай прямой ответ в 2–4 коротких предложениях. В gaps только нерешённые вопросы без повторения summary. ' +
  'Верни {"summary":"вывод","claims":[{"claim":"проверяемый факт","passage":"код фрагмента"}],' +
  '"gaps":["что нужно выяснить"],"changed":false,"delta":""}.';
const photoPrompt = ' Пользователь прислал снимок. Визуальное сходство не доказывает тождество, авторство или дату. ' +
  'Не путай дату съёмки, наиболее раннюю найденную публикацию и оригинал. Укажи, что именно связывает документ ' +
  'с кадром. Без прямой подписи, архивной записи или явной атрибуции не утверждай авторство. ' +
  'Сведения о способах поиска не доказывают происхождения снимка.';

export function verifyReport(answer, documents) {
  const {index}=numberPassages(documents);
  return verifiedAnswer(answer,checkCitations(answer?.claims,documents,index));
}

function verifiedAnswer(answer,{claims,rejected}) {
  if (!clean(answer?.summary) || !Array.isArray(answer.claims) || !Array.isArray(answer.gaps)) invalid();
  if (rejected.length) invalid();
  const gaps = strings(answer.gaps);
  if (!claims.length) return { summary:'Не найдено проверяемых цитат. Вывод отложен.', claims, gaps, changed:false, delta:'' };
  return { summary:prose(answer.summary), claims, gaps, changed:answer.changed === true, delta:prose(answer.delta) };
}

const needsReview = kind => kind === 'deep' || kind === 'challenge';

const phrases = items => [...new Set(strings(items).filter(q => q.length <= 10000))];

// Never demote an explicit search request to a greeting or a product FAQ.
function needsWeb(query) {
  if (/(?:не ищи|без (?:интернета|поиска|веб-поиска)|не используй интернет)/iu.test(query)) return false;
  return /(?:^|[.!?]\s+)(?:пожалуйста[,\s]+)?(?:найди|поищи|проверь (?:дату|новость|факты?|источник|правда ли)|исследуй|проведи исследование)(?:\s|,|$)/iu.test(query.trim())
    || /(?:^|\s)(?:можешь|сможешь) (?:ли )?(?:ты )?(?:найти|проверить|исследовать|разыскать)\s+\S/iu.test(query)
    || /(?:^|[.!?]\s+)(?:(?:какие|покажи|расскажи) )?(?:свежие новости|последние новости|актуальные данные|что нового|что (?:сегодня|сейчас) происходит)(?:\s|[?.!,]|$)/iu.test(query.trim());
}

export async function research({ query, visual, kind, prior, previous, ds, signal, memo, day, collector, pdf, archive, scientific=false, hasReport=false }) {
  // Version the checkpoints so a restart never combines a verdict from an old
  // pipeline with a newly selected set of source passages.
  const ask = (role, prompt, context) => memo('discovery/' + role, () =>
    ds.reason(prompt, context, signal, needsReview(kind) ? 'max' : 'high'));
  const photo = visualLeads(visual);
  const attachment=pdfDocument(pdf,query);
  const plain = !photo && !attachment;
  const info = answer => ({ info:aboutAnswer(answer,query,collector) });
  if (plain && (kind === 'auto' || kind === 'chat') && asksAboutBot(query)) {
    // Keep model latency off Telegram's polling loop. A failed introduction
    // should neither block the research queue nor trigger paid retries.
    const reply = await memo('discovery/about-v2', async () => {
      const deadline = AbortSignal.timeout(30000);
      try {
        return await ds.reason(assistantProfile(collector) + ' ' + aboutStyle +
          ' Верни {"answer":"ответ"}.', { query,prior }, AbortSignal.any([signal,deadline]), 'high');
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ServiceError) && !deadline.aborted) throw error;
        return null;
      }
    });
    return info(reply?.answer);
  }
  // A URL-only watch checks the feed and linked articles locally. No paid
  // search or planning step, and no model call at all for an unchanged set.
  const direct = !!collector && kind==='watch' && !photo && !attachment &&
    /^(?:(?:rss|atom)\s+)?https?:\/\/\S+$/iu.test(query.trim());
  const routing = kind === 'auto' && plain && !needsWeb(query);
  const plan = direct ? {question:query,queries:[]} : kind === 'chat' ? null :
    await ask('plan', assistantProfile(collector) + '\n' + planPrompt + (collector ? toolPrompt : '') +
      (routing ? routePrompt + aboutStyle : ''), { query, prior, kind, day, scientific, hasReport, visual:photo, attachment });
  if (kind === 'auto') {
    const conversational = routing && !plan.watch;
    if (conversational && hasReport && plan.mode==='report' && ['sources','trace','next'].includes(plan.read)) {
      return {read:plan.read};
    }
    if (conversational && plan.mode === 'about') return info(plan.answer);
    if (conversational && plan.mode === 'clarify' && clean(plan.answer)?.endsWith('?')) return {info:clean(plan.answer)};
    kind = conversational && plan.mode === 'chat' ? 'chat' : plan.mode==='challenge' ? 'challenge' : 'deep';
  }
  if (kind === 'chat') {
    const reply = photo ? { answer:photo.text } : await ask('chat',
      assistantProfile(collector) + ' Выполни задачу пользователя в формате {"answer":"текст"}. ' +
      'Этот ответ готовится без веб-проверки. Интерфейс уже укажет это. Не добавляй оговорки про доступ в интернет. ' +
      (plain ? 'Только если спрашивают о твоих возможностях, верни {"about":true,"answer":"ответ"}. ' + aboutStyle : ''),
      { query, prior, attachment });
    if (plain && reply.about === true) return info(reply.answer);
    if (!clean(reply.answer)) invalid();
    return { summary:reply.answer.trim(), question:query, claims:[], gaps:[], chat:true };
  }
  const question = photo ? clean(query) : clean(plan.question) || clean(query);
  const tools=Array.isArray(plan.tools) ? plan.tools : [];
  const wantsScience=scientific || tools.includes('science') || /научн|исследовани[ея]|research|study|метаанализ|статей|doi\b|openalex|crossref/i.test(query);
  const academic=clean(plan.academic) || (wantsScience ? clean(plan.queries?.[0]) || (!attachment && !photo ? question : '') : '');
  const { gather, queries, documents, trace } = collection({ query, question, visual:photo, kind, ds, signal, memo,
    collector, academic, wayback:tools.includes('wayback'), attachment, direct });
  const breadth = { search:2, check:4, watch:3 }[kind] ?? 6;
  const initial = phrases(plan.queries).slice(0,breadth);
  await gather(direct || initial.length ? initial : [(photo?.text || question).slice(0,10000)]);
  const deep = needsReview(kind);
  if (!documents.length && deep) await gather(phrases(plan.alternatives).slice(0,3),true);
  const signature = () => sha(documents.map(d => d.url+' '+d.digest).sort().join(','));
  if (kind === 'watch' && previous?.signature === signature()) return { ...previous, changed:false };
  const meta = { question, queries, date:day, visual:photo, suggestWatch:kind!=='watch' && plan.watch === true,
    request:query, discovery:trace };
  if(direct && !documents.length && previous) return {...previous,changed:false};
  if (!documents.length) return { ...meta, signature:signature(),
    summary:direct ? 'Не удалось прочитать страницу или ленту. Проверю снова по расписанию.'
      : photo ? 'Не удалось найти доступную публикацию, которая подтверждает сведения об этом снимке.'
      : 'Поиск не дал доступных первоисточников. Вывод отложен.',
    claims:[], gaps:[photo ? 'Поможет ссылка на публикацию или исходный файл с подписью.' :
      'Проверьте формулировку или пришлите ссылку.'], changed:false };
  const context = { query, question, day, visual:photo, documents,similar:compareDocuments(documents) };
  const reviews = {};
  if (deep) {
    // Each reader sees the same first pass. Their independent challenges
    // inform a second search before the editor decides what can be asserted.
    const first = { ...context, documents:documents.slice(), queries:queries.slice(), scientific:wantsScience, prior, kind };
    const readers = [
      ['researcher','Выдели аргументы за, их ограничения и первоисточники.'],
      ['skeptic','Найди опровержения и конкурирующие объяснения.'],
      ['method','Оцени методику, даты, независимость и происхождение источников.']
    ];
    // Let all in-flight calls settle and checkpoint before retrying a failed
    // role. Otherwise a late response could race the next lease or a deletion.
    const outcomes = await Promise.allSettled(readers.map(async ([role,prompt]) => {
      const review = await ask(role, prompt + (photo ? photoPrompt : '') +
        ' Если остался существенный пробел, предложи одну новую поисковую фразу, иначе пустую строку.' +
        ' Верни JSON {"notes":["краткие замечания"],"followUp":""}.', first);
      if (!Array.isArray(review.notes)) invalid();
      return review;
    }));
    const failed = outcomes.find(item => item.status === 'rejected');
    if (failed) throw failed.reason;
    const followUps = outcomes.map(({value},idx) => {
      reviews[readers[idx][0]] = strings(value.notes);
      return value.followUp;
    });
    await gather(phrases(followUps).slice(0,9-queries.length),true);
    if(first.documents.length!==documents.length) context.similar=compareDocuments(documents);
  }
  trace.sources=documents.map(d=>({title:d.title,via:d.via||'Веб-поиск',url:d.url,from:d.from,truncated:d.truncated}));
  trace.similar=context.similar;
  const {numbered,index}=numberPassages(documents);
  const args = { ...context, documents:numbered, reviews, previous:previous && { summary:previous.summary, claims:previous.claims }, prior,
    goal:direct ? 'Составь краткую сводку по материалам страницы или ленты. При повторной проверке выдели существенные новые факты.' :
      kind === 'challenge' ? 'Проверь сильнейшие возражения к тезису и выводам' :
      wantsScience ? query + '\nСопоставь результаты исследований, дизайн, выборку и ограничения. Отделяй первичные работы от пересказов.' : query };
  let report, retained=[];
  for (const step of ['verdict','repair']) {
    const raw = await ask('passages-v1/'+step, finalPrompt + (photo ? photoPrompt : '') +
      (step === 'repair' ? ' Исправь цитаты. В correction указаны ранее отклонённые пункты. Подбери действующие коды и пересобери весь ответ, исключая выводы без оснований.' : ''), args);
    const checked=checkCitations(raw?.claims,documents,index);
    if (checked.claims.length>retained.length) retained=checked.claims;
    try {
      report = verifiedAnswer(raw,checked);
      if (report.claims.length || !retained.length) break;
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      args.correction=checked.rejected.map(n=>({position:n,claim:prose(raw.claims[n-1]?.claim).slice(0,320)}));
    }
    if (step==='repair') {
      if (!retained.length) throw new ServiceError('DeepSeek','проверка цитат',true);
      // Discard the whole interpretation, including the delta and reviewer
      // notes. Only quote the verified source passages from a single draft.
      report={partial:true,summary:'Часть оснований не удалось проверить. Вывод отложен. В полном отчёте доступны сверенные фрагменты источников.',
        claims:retained.map(c=>({...c,claim:'Фрагмент источника'})),
        gaps:['Проверить, достаточно ли этих фрагментов для вывода.'],changed:false,delta:''};
    }
  }
  if (photo && !report.claims.length) report.summary = 'Данных для уверенного вывода по этому снимку пока нет.';
  const known = new Set(previous?.seen ?? []);
  const fingerprints = report.claims.map(c => sha(c.quote.toLowerCase()));
  const novel = fingerprints.some(key => !known.has(key));
  const changed = !report.partial && !!previous && novel && (!previous.claims.length || (report.changed && !!report.delta));
  signal.throwIfAborted();
  archive?.(documents);
  return { ...meta, ...report, signature:signature(), reviews:report.partial ? {} : reviews, changed, delta:changed ? report.delta : '',
    seen:[...new Set([...known, ...fingerprints])] };
}

// All renderers must agree on source numbering, including for saved revisions.
export function evidenceIndex(claims) {
  const citations = new Map();
  const findings = [];
  for (const c of claims) {
    const upload=c.upload && /^attachment:[0-9a-f]{64}$/.test(c.url);
    const url = upload ? c.url : canonical(c.url);
    if (!url) continue;
    if (!citations.has(url)) citations.set(url, {
      number:citations.size + 1, upload, label:[c.title,c.author,c.date?.slice(0,10),!upload&&c.via].filter(Boolean).join(' · ')
    });
    findings.push({ number:citations.get(url).number, claim:c.claim, quote:c.quote, digest:c.digest,upload });
  }
  return { findings, citations };
}

export function discoveryNotes(trace) {
  if(!trace?.sources) return [];
  const notes=['Текстов изучено — '+trace.sources.length+'. Точных повторов исключено — '+trace.duplicates+'.'];
  if(trace.requested?.length) notes.push('Задание сборщику · '+trace.requested.join(', '));
  if(trace.unavailable) notes.push('Дополнительный обход сайтов был недоступен.');
  if(trace.sources.some(d=>d.truncated)) notes.push('Часть длинных материалов прочитана выборочно.');
  const label=i=>trace.sources[i-1]?.title;
  for(const [a,b] of trace.similar) notes.push('Возможная перепечатка · '+label(a)+' / '+label(b));
  for(const doc of trace.sources) {
    if(doc.from) notes.push(doc.via+' · '+doc.from+' → '+doc.url);
    else if(doc.via!=='Веб-поиск') notes.push(doc.via+' · '+doc.title);
  }
  return notes;
}

export function formatReport(result, full = false, { inline = false } = {}) {
  if (result.chat) return 'Диалог без веб-проверки\n\n' + result.summary;
  const lines = [result.question, '', result.summary];
  const visual = visualLeads(result.visual);
  if (visual) lines.push('',photoStatus(visual));
  if (result.delta && result.changed) lines.push('', 'Изменения', result.delta);
  const { findings, citations } = evidenceIndex(result.claims);
  if (findings.length) lines.push('', 'Основания');
  for (const c of findings) {
    lines.push('[' + c.number + '] ' + c.claim);
    if (full) {
      lines.push('«' + c.quote + '»');
      if (!inline && !c.upload) lines.push('SHA-256 нормализованного текста · ' + c.digest);
      lines.push('');
    }
  }
  if (citations.size) lines.push('', 'Источники');
  for (const [url, source] of citations) lines.push('[' + source.number + '] ' + source.label,
    source.upload?'SHA-256 файла · '+url.slice(11):url);
  if (result.gaps.length) lines.push('', 'Открытые вопросы', ...result.gaps.map(gap => '• ' + gap));
  if (full) {
    if (visual?.matches.length) {
      lines.push('', 'Страницы для визуальной сверки', 'Сходство само по себе не подтверждает авторство.');
      for (const {title,url} of visual.matches) lines.push(title,url);
    }
    lines.push('', 'Поиск · ' + result.date, ...result.queries,...discoveryNotes(result.discovery));
    for (const [role,title] of [['researcher','Анализ'],['skeptic','Критика'],['method','Методология']]) {
      if (result.reviews?.[role]) lines.push('', title, ...result.reviews[role]);
    }
  }
  return lines.join('\n');
}
