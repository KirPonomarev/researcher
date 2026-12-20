import { esc, highlight } from './views.js';
import { verdicts } from './evidence-view.js';
import { stances } from './study.js';
import { relatedQuestions } from './answer.js';
import { contents, historyView, inlineHistory, startView } from './inquiry/navigation.js';
import { dependencies, evidenceLabel } from './inquiry/evidence.js';

const button = (key, text) => `<button type="button" data-ask="${key}">${text}</button>`;
const reference = (row, label, title = '') =>
  `<button type="button" data-action="open-source" data-id="${esc(row.sourceId || row.id)}" data-page="${esc(row.page)}"
    title="${esc(title || row.title)}">${esc(label)}</button>`;

function prompts(heading, choices) {
  if (!choices.length) return '';
  return `<section class="ask-prompts"><h3>-- ${heading}</h3>${choices.map(text =>
    `<button data-ask="example" data-text="${esc(text)}">- ${esc(text)}</button>`).join('')}</section>`;
}

export function askView(engine, ui) {
  const { draft, result, panel, full } = ui;
  return `<div class="ask-page ${result ? 'has-answer' : 'ask-start'}">
    ${contents(engine,ui)}
    <div class="ask-sheet">
      <h1><button data-shell="directory" title="Открыть другое дело или раздел"># ${esc(engine.case.title)}</button></h1>
      <form id="ask-form" role="search" aria-label="Исследовать вопрос">
        <label for="question">##</label>
        <textarea rows="1" id="question" aria-label="Ваш вопрос" maxlength="256" enterkeyhint="search"
          placeholder="Задать вопрос…" autocomplete="off" required>${esc(draft)}</textarea>
        <button type="button" data-action="import" title="Добавить источник" aria-label="Добавить источник">+</button>
        <button type="submit" class="ask-submit" aria-label="Исследовать" title="Enter — исследовать, Shift + Enter — новая строка">↵</button>
      </form>
      ${full ? historyView(ui) : result ? inlineHistory(ui)+answer(result,panel,engine) : startView(engine,ui)}
    </div>
  </div>`;
}

function fragments(hits) {
  const render = hit => `<li>${reference(hit, hit.title)}<small>${esc(hit.label)}</small>
    <p>${highlight(hit.snippet)}</p></li>`;
  if (!hits.length) return '';
  return `<ol class="ask-fragments">${hits.slice(0,3).map(render).join('')}</ol>` +
    (hits.length <= 3 ? '' : `<details><summary>Ещё фрагменты · ${hits.length - 3}</summary>
      <ol class="ask-fragments">${hits.slice(3).map(render).join('')}</ol></details>`);
}

function citations(dossier) {
  if (!dossier?.sources.length) return '';
  const [first] = dossier.sources;
  const showPages = dossier.sources.length === 1 && first.passages.length > 1 && first.passages.length <= 4;
  return `<section class="ask-citations"><h3>-- ${dossier.sources.length===1?'Источник':'Источники'}</h3>
    ${dossier.sources.map(s=>`<div><span>[${s.number}]</span>
      ${reference({id:s.id,page:s.passages[0].page},evidenceLabel(s),s.title+' · '+s.passages[0].label)}
    </div>`).join('')}
    ${showPages ? `<footer class="ask-locations">${first.passages.map(p=>
      reference({id:first.id,page:p.page},p.label.split(' · ')[0],p.label)).join('')}</footer>` : ''}
  </section>`;
}

function answer({ query, claim, hits, dossier, change }, panel, engine) {
  const local = engine.localWorkspace;
  const found = hits.length > 0;
  const tools = [];
  if (claim) {
    tools.push(['deepen','Углубить']);
    if (local) tools.push(['challenge','Оспорить']);
    if (dossier?.sources.length) tools.push(['strength','Устойчивость']);
    if (dossier) tools.push(['report','Отчёт']);
  }
  if (local) tools.push(['watch','Следить']);
  return `<article id="ask-answer" aria-labelledby="answer-title">
    <p class="asked" hidden>Ответ на вопрос «${esc(query)}»</p>
    ${change ? `<p class="ask-note" role="status">${esc(change)}</p>` : ''}
    ${claim ? `
      <h2 tabindex="-1" id="answer-title">-- ${esc(verdicts[claim.verdict])}</h2>
      ${claim.question !== query && !engine.study?.hypotheses?.[claim.id]?.aliases?.includes(query) ? `<p class="ask-match">${esc(claim.question)}</p>` : ''}
      ${claim.verdict==='supported' ? `<p class="ask-summary">${esc(claim.statement)}</p>` : ''}
      <p class="ask-summary">${esc(claim.reasoning)}</p>
      ${dossier ? citations(dossier) : '<p role="alert">Версия источника изменилась. Откройте доказательства перед выпуском отчёта.</p>'}`
    : `<h2 tabindex="-1" id="answer-title">-- ${found ? 'Что нашлось в документах' : 'В этом деле совпадений нет'}</h2>
      <p class="ask-summary">${found ? 'Готового вывода по этому вопросу нет. Откройте фрагмент, чтобы проверить контекст.'
        : 'Попробуйте ключевые слова или добавьте источник. Отсутствие совпадений не опровергает гипотезу.'}</p>
      ${found ? prompts('Близкие вопросы с ответами',relatedQuestions(engine,query)) : ''}`}
    <div class="ask-actions" role="group" aria-label="Действия с ответом">
      ${!claim && local ? button('discover','Искать публикации') + button('claim','Создать тезис') : ''}
      ${!claim && (!local || !found) ? '<button data-action="import">Добавить источник</button>' : ''}
      ${tools.map(([key,label]) => `<button data-ask="${key}" aria-controls="ask-panel" aria-expanded="${panel===key}">${label}</button>`).join('')}
    </div><section id="ask-panel" aria-live="polite" hidden></section>
    ${claim ? '' : fragments(hits)}
  </article>`;
}

export function deeper({ claim, hits }, engine) {
  const evidence = new Set(claim.evidence.map(ref => ref.sourceId + '/' + ref.page));
  const other = hits.filter(hit => !evidence.has(hit.id + '/' + hit.page));
  const related = engine.claims().filter(row => row.id !== claim.id && row.question.length<=256)
    .map(row => ({ row, score:row.evidence.filter(e => claim.evidence.some(r => r.sourceId === e.sourceId)).length }))
    .filter(x => x.score).sort((a,b) => b.score - a.score).slice(0,3).map(x => x.row.question);
  const plan = engine.study?.hypotheses?.[claim.id];
  return `<h2>## Что именно проверяли</h2><p>${esc(claim.statement)}</p>
    ${claim.horizon ? `<h3>-- Границы вывода</h3><p>${esc(claim.horizon)}</p>` : ''}
    ${plan?.alternative ? `<h3>-- Другое объяснение</h3><p>${esc(plan.alternative)}</p>` : ''}
    ${plan?.test ? `<h3>-- Как проверить</h3><p>${esc(plan.test)}</p>` : ''}
    ${prompts('Вопросы по тем же источникам',related)}
    ${other.length ? '<h3>-- Другие совпадения в документах</h3>'+fragments(other) : ''}
    ${engine.localWorkspace ? `<div class="ask-next"><button data-action="open-plan" data-id="${esc(claim.id)}">В лабораторию</button>
      ${button('discover','Искать публикации')}</div>` : ''}`;
}

export function strength({ dossier }) {
  const rows = dependencies(dossier);
  const unknown = dossier.sources.some(s=>s.passages.some(p=>!p.roots.length || p.status==='unassessed'));
  return `<h2>## Что изменится без этих данных?</h2>
    <p>Для каждой группы источников считаем, какие фрагменты останутся после её исключения. Оценка в деле не меняется.</p>
    ${rows.map(r=>`<section><h3>-- Без ${r.sourceNumbers.map(n=>'['+n+']').join(' и ')}</h3>
      <p title="${esc(r.root)}">Осталось фрагментов ${r.remaining} из ${r.total}.</p>
      <p>${r.withoutSupport ? 'Все фрагменты в пользу утверждения исчезли.' :
        'В пользу утверждения осталось фрагментов — '+r.supports+'.'}</p></section>`).join('')}
    ${unknown || !rows.length ? '<p>Для части материалов независимость данных не установлена.</p>' : ''}
    <div class="ask-next">${button('report','Открыть отчёт')}</div>`;
}

export function challenge(run) {
  const { plan } = run.packet.branches[0];
  const decision = run.result[0];
  const concerns = decision.concerns.filter(item => item !== plan.alternative);
  return `<h2>## Другое объяснение</h2><p>${esc(plan.alternative)}</p>
    <h3>-- Что показала перепроверка</h3><p>${esc(decision.summary)}</p>
    ${concerns.length ? `<ul>${concerns.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : ''}
    <h3>-- Что проверить дальше</h3><p>${esc(decision.next)}</p>
    <p class="ask-note">Локальная проверка · раундов ${decision.rounds}. Редакционная оценка сохранена без изменений.</p>
    <div class="ask-next">${button('run','Посмотреть ход проверки')}</div>`;
}

export function report({ dossier },local) {
  const { assessment:claim, sources } = dossier;
  return `<h2>## Полный отчёт</h2>
    <p class="ask-note">Редакция ${claim.revision} · ${esc(claim.revisionDate)}</p>
    <h3>-- Проверяемое утверждение</h3><p>${esc(claim.statement)}</p>
    ${claim.horizon ? `<h3>-- Границы вывода</h3><p>${esc(claim.horizon)}</p>` : ''}
    <h3>-- На чём основан вывод</h3>
    <ol class="ask-fragments">${sources.map(s=>`<li><strong>[${s.number}] ${esc(s.title)}</strong>
      <small>${esc(s.publisher)} · версия ${s.version}</small>
      ${s.passages.map(p=>`<div class="ask-passage">${reference({id:s.id, page:p.page},p.label,s.title)}
      <p><strong>${esc(stances[p.stance])}.</strong> ${esc(p.note)}</p>
      <details><summary>Текст фрагмента</summary><blockquote>${esc(p.text)}</blockquote></details></div>`).join('')}</li>`).join('')}</ol>
    ${!sources.length ? '<p>Связанных фрагментов пока нет.</p>' : ''}
    <div class="ask-next">${button('save','Скачать TXT')+button('json','Скачать JSON')+button('print','Печать / PDF')}
      ${local ? `<button data-action="jump" data-id="claim:${esc(claim.id)}">К доказательствам</button>` : ''}</div>`;
}

export function watchForm(query, interval = 15) {
  return `<h2>## Следить за темой</h2>
    <p>Пока Ресерчер открыт, он проверяет новые документы в этом деле. Выберите одно или два ключевых слова.</p>
    <form id="ask-watch"><label>Ключевые слова<input name="keywords" maxlength="256" required value="${esc(query)}"></label>
      <label>Как часто<select name="interval">${[[15,'Раз в 15 минут'],[60,'Каждый час'],[360,'Раз в 6 часов'],[1440,'Каждый день']]
        .map(([min,label]) => `<option value="${min}" ${min===interval ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <button class="button button-primary">Включить</button>
    </form><p role="status" id="watch-status"></p>
    <div class="ask-next"><button data-view="monitor">Управлять наблюдениями</button></div>`;
}
