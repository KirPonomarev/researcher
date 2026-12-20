import { esc } from '../html.js';
import { queryKey } from './history.js';

function row(label, attr, count = '', active = false) {
  return `<button type="button" ${attr} ${active ? 'aria-current="true"' : ''}>
    <span>${esc(label)}</span><span>${esc(count)}</span></button>`;
}

const ask = (label, query, mark='', active=false) =>
  row(label,`data-ask="recall" title="${esc(query)}" data-text="${esc(query)}"`,mark,active);

function recentRows(engine, ui) {
  const items = ui.history.value.rows;
  const headings = engine.study?.hypotheses;
  return items.slice(0,6).map((item,i) => {
    const active = ui.result && queryKey(ui.result.query) === queryKey(item.query);
    const repeated = items.slice(0,6).some(r=>r!==item && r.claimId===item.claimId);
    const label = !repeated && headings?.[item.claimId]?.title || item.query;
    return ask('- '+label,item.query,items.length-i,active);
  }).join('');
}

function examples(engine) {
  const claims = engine.claims?.() || [];
  const list = claims.length
    ? claims.map(row => engine.study?.hypotheses?.[row.id]?.aliases?.[0] || row.question)
    : engine.study ? [engine.study.question] : [engine.case.subtitle, engine.case.defaultQuery];
  return [...new Set(list)].filter(s => s?.trim() && s.length <= 256);
}

function list(heading, items, kind) {
  if (!items.length) return '';
  return `<section class="ask-prompts"><h2>## ${heading}</h2>${items.map(q =>
    `<button data-ask="${kind}" data-text="${esc(q)}">- ${esc(q)}</button>`).join('')}</section>`;
}

export function startView(engine,ui) {
  const { rows, paused } = ui.history.value;
  const recent = paused ? [] : rows.slice(0,4).map(r=>r.query);
  const known = new Set(recent.map(queryKey));
  const picks = examples(engine).filter(s=>!known.has(queryKey(s))).slice(0,recent.length ? 3 : 6);
  const size = engine.sources().length;
  return `<div class="ask-under">
    ${list('Недавние запросы',recent,'recall')}
    ${size ? list('Вопросы дела',picks,'example') : '<p class="ask-hint">В деле пока нет источников. Добавьте PDF, TXT или Markdown.</p>'}
    <div class="ask-next"><button data-shell="quick">Поиск по базе ⌘K</button>
    <button data-action="import">Добавить источник</button></div>
  </div>`;
}

export function contents(engine,ui) {
  const { rows,paused } = ui.history.value;
  const size = engine.sources().length;
  const local = engine.localWorkspace;
  const items = rows.length && !paused && ui.result ? recentRows(engine,ui) : '';
  return `<aside class="ask-index" aria-label="Оглавление">
    <div class="ask-brandline"><button class="ask-brand" data-shell="directory" title="Все разделы">/ Ресерчер.md</button>
      <button class="ask-fold" aria-controls="ask-nav" aria-expanded="false" data-ask="menu">Меню</button></div>
    <nav id="ask-nav" aria-label="Разделы исследования">
      ${row('Новый запрос','class="ask-new" data-ask="clear" aria-keyshortcuts="/"','/', !ui.result && !ui.full)}
      ${row(paused ? 'История (пауза)' : 'История','data-ask="history"',rows.length,ui.full)}
      ${items}
      ${rows.length>6 && items ? row('Вся история','data-ask="history"','…') : ''}
      ${row('Источники','data-view="sources"',size)}
      ${local ? row('Мониторинг','data-view="monitor"') : row('Досье','data-view="dossier"')}
      <div class="ask-tools">
        ${local ? row('Лаборатория','data-view="lab"',engine.claims().length) : ''}
        ${(engine.otherCases || []).slice(0,3).map(item =>
          row(item.label || item.title, `data-action="select-workspace" data-id="${esc(item.id)}" title="Открыть дело «${esc(item.title)}»"`,'↗')).join('')}
        ${local ? row('Новое дело','data-action="create-workspace"','+') : ''}
        <button type="button" class="ask-theme" data-ask="theme"><span class="to-dark">Тёмная тема</span><span class="to-light">Светлая тема</span></button>
        ${row('Все разделы','class="ask-menu" data-shell="directory" aria-haspopup="dialog"','…')}
      </div>
    </nav>
  </aside>`;
}

export function inlineHistory(ui) {
  const { rows,paused } = ui.history.value;
  if (paused || !ui.result) return '';
  const others = rows.filter(r=>queryKey(r.query)!==queryKey(ui.result.query)).slice(0,2);
  return `<div class="ask-inline">${list('Недавние запросы',others.map(r=>r.query),'recall')}</div>`;
}

const format = new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
export function historyView(ui) {
  const { rows, paused } = ui.history.value;
  const message = ui.history.durable
    ? 'В этом браузере сохраняются последние 60 запросов по делу.'
    : 'История доступна только до закрытия страницы.';
  return `<section class="ask-history"><h2>## История запросов</h2>
    <p>${message}</p>
    <div class="ask-next"><button data-ask="pause">${paused?'Возобновить запись':'Приостановить запись'}</button>
    ${rows.length ? '<button data-ask="purge">Очистить историю</button>' : ''}
    <button data-ask="history">Вернуться</button></div>
    ${ui.confirm ? `<div class="ask-confirm"><p>Удалить историю запросов этого дела?</p>
      <button data-ask="erase">Удалить</button> <button data-ask="purge">Отмена</button></div>`:''}
    ${rows.length ? `<input type="search" id="history-filter" aria-label="Найти в истории" placeholder="Найти в истории" autocomplete="off">
      <ol>${rows.map((r,i)=>`<li>${ask(r.query,r.query)}<time datetime="${new Date(r.at).toISOString()}">${format.format(r.at)}</time>
        <button data-ask="forget" data-index="${i}" aria-label="Убрать запрос ${i+1}" title="Убрать из истории">×</button></li>`).join('')}</ol>
      <p class="history-none" hidden>Совпадений нет.</p>` : '<p>Здесь появятся ваши вопросы.</p>'}</section>`;
}
