import { esc, highlight } from './views.js';
import { icon } from './workbench.js';
import { verdicts } from './evidence-view.js';
import { stances } from './study.js';
import { relatedQuestions } from './answer.js';

const plural = new Intl.PluralRules('ru');
const countSources = n => n + ' ' + ({ one:'источник',few:'источника',many:'источников' }[plural.select(n)] || 'источника');
const button = (key, text, symbol) =>
  `<button type="button" data-ask="${key}">${symbol ? icon(symbol) : ''}${text}</button>`;
const reference = (row, label, title = '') =>
  `<button type="button" data-action="open-source" data-id="${esc(row.sourceId || row.id)}" data-page="${esc(row.page)}"
    title="${esc(title || row.title)}">${esc(label)}</button>`;

function prompts(heading, choices, symbol = 'reply') {
  if (!choices.length) return '';
  return `<section class="ask-prompts"><h2>${heading}</h2>${choices.map(text =>
    `<button data-ask="example" data-text="${esc(text)}">${icon(symbol)}<span>${esc(text)}</span></button>`).join('')}</section>`;
}

function suggestions(engine, recent) {
  const claims = engine.claims?.() || [];
  const title = engine.case.title;
  const questions = claims.map(row => row.question);
  const examples = claims.length
    ? [title.endsWith('?') && engine.study?.hypotheses ? title : questions[0],
       ...claims.slice(1).sort((a,b) => b.evidence.length - a.evidence.length).map(c => c.question)]
    : engine.study ? [engine.study.question] : [engine.case.subtitle, engine.case.defaultQuery];
  const choices = [...new Set(examples)].filter(t => t && t.length <= 256 && !recent.includes(t));
  return prompts('Недавние вопросы', recent.slice(0,3),'clock') +
    prompts('Примеры вопросов', choices.slice(0, Math.max(0, 3-recent.length)));
}

export function askView(engine, { draft, recent, result, panel }) {
  const size = engine.sources().length;
  return `<div class="ask-page ${result ? 'has-answer' : 'ask-start'}">
    ${result ? '' : '<h1>Что проверим?</h1>'}
    <form id="ask-form" role="search" aria-label="Исследовать вопрос">
      <textarea rows="1" id="question" aria-label="Ваш вопрос" maxlength="256" enterkeyhint="search"
        placeholder="Задайте вопрос или вставьте утверждение" required>${esc(draft)}</textarea>
      <div class="ask-controls">
        <button type="button" data-action="import" title="Добавить источник" aria-label="Добавить источник">${icon('attach')}</button>
        <button type="button" data-view="sources" title="Открыть источники дела">${countSources(size)}</button>
        <button type="submit" class="ask-submit" title="Enter — исследовать, Shift + Enter — новая строка">Исследовать ${icon('enter')}</button>
      </div>
    </form>
    ${!result ? `<div class="ask-under"><span>${engine.study ? 'Поиск по материалам дела на этом Mac' : 'Поиск по учебным материалам в браузере'}</span>
      <button data-shell="quick" aria-haspopup="dialog">Быстрый поиск <kbd>⌘ K</kbd></button></div>
      ${size || recent.length ? suggestions(engine, recent) : '<div class="ask-hint">В деле пока нет источников. Добавьте PDF, TXT или Markdown.</div>'}`
      : answer(result, panel, engine)}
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

function sources(claim) {
  const unique = claim.evidence.filter((row,i,rows) => rows.findIndex(r => r.sourceId === row.sourceId) === i);
  if (!unique.length) return '';
  const authors = row => row.publisher?.split(' · ')[0] || row.title;
  const correction = row => /^(поправка|erratum|correction)/iu.test(row.title);
  const label = row => {
    if (correction(row)) return row.title;
    const same = unique.some(other => other !== row && authors(row) === authors(other) && !correction(other));
    return same ? row.title : authors(row);
  };
  return `<div class="ask-citations"><span>Источники</span>
    ${unique.map((row,i) => reference(row, (i+1) + '. ' + label(row),row.title+' · '+row.label)).join('')}
  </div>`;
}

function answer({ query, claim, hits }, panel, engine) {
  const local = Boolean(engine.study);
  const found = hits.length > 0;
  const tools = claim ? [['deepen','Углубить','search'],['challenge','Оспорить','challenge'],['report','Полный отчёт','file']] : [];
  if (local) tools.push(['watch','Следить','pulse']);
  return `<article id="ask-answer" aria-labelledby="answer-title">
    <p class="asked" hidden>Ответ на вопрос «${esc(query)}»</p>
    ${claim ? `
      ${claim.question !== query ? `<p class="ask-match">Вопрос из дела · ${esc(claim.question)}</p>` : ''}
      <h1 tabindex="-1" id="answer-title">${esc(claim.verdict === 'limited' ? 'Пока нельзя сказать наверняка' : verdicts[claim.verdict])}</h1>
      <p class="ask-summary">${esc(claim.reasoning)}</p>
      ${sources(claim)}`
    : `<h1 tabindex="-1" id="answer-title">${found ? 'Что нашлось в документах' : 'В этом деле совпадений нет'}</h1>
      <p class="ask-summary">${found ? 'Готового вывода по этому вопросу нет. Откройте фрагмент, чтобы проверить контекст.'
        : 'Попробуйте ключевые слова или добавьте источник. Отсутствие совпадений не опровергает гипотезу.'}</p>
      ${found ? prompts('Близкие вопросы с ответами',relatedQuestions(engine,query)) : ''}`}
    <div class="ask-actions" role="group" aria-label="Действия с ответом">
      ${!claim && local ? button('discover','Искать публикации','search') + button('claim','Создать тезис','plus') : ''}
      ${!claim && (!local || !found) ? `<button data-action="import">${icon('attach')}Добавить источник</button>` : ''}
      ${tools.map(([key,label,symbol]) => `<button data-ask="${key}" aria-controls="ask-panel" aria-expanded="${panel===key}">${icon(symbol)}${label}</button>`).join('')}
    </div><section id="ask-panel" aria-live="polite" hidden></section>
    ${claim ? '' : fragments(hits)}
  </article>`;
}

export function deeper({ claim, hits }, engine) {
  const evidence = new Set(claim.evidence.map(ref => ref.sourceId + '/' + ref.page));
  const other = hits.filter(hit => !evidence.has(hit.id + '/' + hit.page));
  const related = engine.claims().filter(row => row.id !== claim.id)
    .map(row => ({ row, score:row.evidence.filter(e => claim.evidence.some(r => r.sourceId === e.sourceId)).length }))
    .filter(x => x.score).sort((a,b) => b.score - a.score).slice(0,3).map(x => x.row.question);
  return `<h2>Что именно проверяли</h2><p>${esc(claim.statement)}</p>
    ${claim.horizon ? `<h3>Границы вывода</h3><p>${esc(claim.horizon)}</p>` : ''}
    ${prompts('Вопросы по тем же источникам',related)}
    ${other.length ? '<h3>Другие совпадения в документах</h3>'+fragments(other) : ''}
    <div class="ask-next"><button data-action="open-plan" data-id="${esc(claim.id)}">${icon('lab')}В лабораторию</button>
    ${button('discover','Искать публикации','search')}</div>`;
}

export function challenge(run) {
  const { plan } = run.packet.branches[0];
  const decision = run.result[0];
  const concerns = decision.concerns.filter(item => item !== plan.alternative);
  return `<h2>Другое объяснение</h2><p>${esc(plan.alternative)}</p>
    <h3>Что показала перепроверка</h3><p>${esc(decision.summary)}</p>
    ${concerns.length ? `<ul>${concerns.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : ''}
    <h3>Что проверить дальше</h3><p>${esc(decision.next)}</p>
    <p class="ask-note">Локальная проверка · раундов ${decision.rounds}. Редакционная оценка сохранена без изменений.</p>
    <div class="ask-next">${button('run','Посмотреть ход проверки','lab')}</div>`;
}

export function report({ claim }) {
  return `<h2>Полный отчёт</h2>
    <p class="ask-note">Редакция ${claim.revision} · ${esc(claim.revisionDate)}</p>
    <h3>Проверяемое утверждение</h3><p>${esc(claim.statement)}</p>
    ${claim.horizon ? `<h3>Границы вывода</h3><p>${esc(claim.horizon)}</p>` : ''}
    <h3>На чём основан вывод</h3>
    <ol class="ask-fragments">${claim.evidence.map(row => `<li>${reference(row,row.title)}
      <small>${esc(row.publisher)} · ${esc(row.label)}</small>
      <p><strong>${esc(stances[row.stance])}.</strong> ${esc(row.note)}</p></li>`).join('')}</ol>
    ${!claim.evidence.length ? '<p>Связанных фрагментов пока нет.</p>' : ''}
    <div class="ask-next">${button('save','Скачать TXT','file')}${button('print','Печать / PDF','book')}
      <button data-action="jump" data-id="claim:${esc(claim.id)}">${icon('evidence')}К доказательствам</button></div>`;
}

export function plainReport({ query, claim }) {
  return [query, claim.question === query ? '' : claim.question, 'Редакция ' + claim.revision + ' · ' + claim.revisionDate,
    claim.statement, verdicts[claim.verdict], claim.reasoning, claim.horizon,
    ...claim.evidence.map((ref,i) => [(i+1)+'. '+ref.title,ref.publisher,ref.label,stances[ref.stance],ref.note,ref.url,ref.doi]
      .filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
}

export function watchForm(query, interval = 15) {
  return `<h2>Следить за темой</h2>
    <p>Пока Ресерчер открыт, он проверяет новые документы в этом деле. Выберите одно или два ключевых слова.</p>
    <form id="ask-watch"><label>Ключевые слова<input name="keywords" maxlength="256" required value="${esc(query)}"></label>
      <label>Как часто<select name="interval">${[[15,'Раз в 15 минут'],[60,'Каждый час'],[360,'Раз в 6 часов'],[1440,'Каждый день']]
        .map(([min,label]) => `<option value="${min}" ${min===interval ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <button class="button button-primary">Включить</button>
    </form><p role="status" id="watch-status"></p>
    <div class="ask-next"><button data-view="monitor">${icon('pulse')}Управлять наблюдениями</button></div>`;
}
