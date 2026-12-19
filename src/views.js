import { apiURL } from './local-client.js';

const statuses = {
  confirmed: 'Подтверждено',
  reported: 'Сообщено',
  disputed: 'Оспаривается'
};
const dateFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const date = (value, precision) => {
  if (!value) return '—';
  if (precision === 'year') return value.slice(0, 4);
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isNaN(parsed.getTime()) ? value : dateFormat.format(parsed).replace(/ г\.$/, '');
};
const badge = (text, tone = '') => `<span class="tag ${tone}">${esc(text)}</span>`;
const status = key => badge(statuses[key], 'tag-' + key);
const option = (value, label, active) => `<option value="${esc(value)}"${active === value ? ' selected' : ''}>${esc(label)}</option>`;
export const action = (label, name, data = {}, style = '') =>
  `<button type="button" class="button ${style}" data-action="${name}" ${Object.entries(data).map(([key, value]) => `data-${key}="${esc(value)}"`).join(' ')}>${esc(label)}</button>`;
const sourceLink = (label, id, page) => action(label, 'open-source', { id, page }, 'button-quiet source-link');
const panel = (body, extra = '') => `<section class="panel ${extra}">${body}</section>`;
const empty = (title, text) => `<div class="empty"><h2 class="empty-title">${esc(title)}</h2><p>${esc(text)}</p></div>`;
const title = (heading, description, eyebrow = '') =>
  `<header class="page-intro">${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ''}
    <h1 class="page-title">${esc(heading)}</h1><p class="page-description">${esc(description)}</p></header>`;
const highlight = value => esc(value).replaceAll('\x01', '<mark>').replaceAll('\x02', '</mark>');
const number = new Intl.NumberFormat('ru');

function snapshot(state, engine) {
  return `<label class="field snapshot-field"><span class="field-label">Известно к дате</span>
    <input type="date" name="asOf" aria-label="Известно к дате" value="${esc(state.asOf)}"></label>
    ${state.asOf ? action('Сбросить дату', 'clear-date', {}, 'button-quiet') : ''}
    ${state.asOf ? '' : action('Срез на ' + date(engine.case.snapshotDate), 'demo-date', {}, 'button-quiet')}`;
}

function kindFilter(engine, state) {
  const values = [...new Set(engine.sources().map(item => item.kind))].sort((a, b) => a.localeCompare(b, 'ru'));
  return `<label class="field"><span class="field-label">Тип источника</span><select name="kind">
    ${option('', 'Все типы', state.kind)}${values.map(value => option(value, value, state.kind)).join('')}
  </select></label>`;
}

function researchRail(engine, state) {
  const draftSize = state.draft.length;
  const sourceCount = engine.sources({ asOf: state.asOf }).length;
  const entityCount = engine.entities().length;
  return `<aside class="inspector stack" aria-label="Материалы расследования">
    ${panel(`<div class="panel-head"><span class="eyebrow">Материалы дела</span></div>
      <h2 class="panel-title">${esc(engine.case.title)}</h2>
      <p>${esc(state.asOf ? 'Материалы дела, доступные к выбранной дате.' : engine.case.description)}</p>
      <dl class="case-stats"><div><dt>Источники</dt><dd>${sourceCount}</dd></div>
        <div><dt>Сущности</dt><dd>${entityCount}</dd></div>
        <div><dt>События</dt><dd>${engine.events(state.asOf).length}</dd></div></dl>
      ${action('Открыть хронологию', 'navigate', { view: 'timeline' }, 'button-secondary')}`, 'case-panel')}
    ${panel(`<h2 class="panel-title">Рабочее досье</h2>
      <p>${draftSize ? 'Добавлено фрагментов · ' + draftSize : 'Добавляйте найденные фрагменты, чтобы собрать справку с цитатами.'}</p>
      ${action('Открыть досье', 'navigate', { view: 'dossier' }, 'button-quiet')}`)}
  </aside>`;
}

function addCitation(id, page, state) {
  const added = state.draft.some(ref => ref.sourceId === id && ref.page === page);
  const label = added ? (state.localResearch ? 'Убрать из черновика' : 'Убрать из досье')
    : (state.localResearch ? '+ В черновик' : '+ В досье');
  return action(label, added ? 'remove' : 'add', { id, page }, 'button-quiet citation-action');
}

function searchView(engine, state) {
  const hits = state.localHits ?? engine.search(state);
  return `${title('Поиск по источникам', 'Ищите по корпусу документов, открывайте фрагменты и добавляйте основания в досье.', 'Исследовательская база')}
    <form class="search-form" id="search-form" role="search">
      <input class="search-input" type="search" name="query" aria-label="Поиск по документам" value="${esc(state.query)}" placeholder="Например, терминал" maxlength="256" required>
      <button class="button button-primary" type="submit">Найти</button>
    </form>
    <div class="filters search-filters">${kindFilter(engine, state)}${snapshot(state, engine)}</div>
    <div class="workspace-grid">
      <section class="results" aria-labelledby="results-title">
        <div class="section-bar"><h2 id="results-title">Найденные фрагменты</h2><span class="result-count">${number.format(hits.length)}${hits.length === 80 ? '+' : ''}</span></div>
        ${hits.map(hit => `<article class="result">
          <div class="metadata">${badge(hit.kind)} <span>${esc(hit.publisher)}</span> <time datetime="${esc(hit.published)}">${date(hit.published, hit.publicationPrecision)}</time></div>
          <h3 class="result-title">${sourceLink(hit.title, hit.id, hit.page)}</h3>
          <p class="result-excerpt">${highlight(hit.snippet)}</p>
          <div class="result-actions"><span class="source-locator">${esc(hit.label)} · версия ${hit.version}${hit.method === 'ocr' ? ' · OCR' : ''}</span>
            ${addCitation(hit.id, hit.page, state)}</div>
        </article>`).join('') || empty('Совпадений нет', 'Попробуйте другой запрос, тип источника или дату.')}</section>
      ${researchRail(engine, state)}
    </div>`;
}

function sourcesView(engine, state) {
  const items = engine.sources(state);
  return `${title('Источники', 'Архив документов с датой публикации, поступления и версиями.')}
    <div class="filters">${kindFilter(engine, state)}${snapshot(state, engine)}</div>
    <div class="record-list">${items.map(item => `<article class="list-row">
      <div><h2 class="result-title">${sourceLink(item.title, item.id, 1)}</h2>
        <div class="metadata">${badge(item.kind)}<span>${esc(item.publisher)}</span></div></div>
      <div class="record-info"><span>${date(item.published, item.publicationPrecision)} · ${item.pageCount} стр./фр.</span>
        ${badge('Версия ' + item.version)}${item.local ? badge('Локальный') : ''}</div>
    </article>`).join('') || empty('Источники не найдены', 'Измените тип источника или дату.')}</div>`;
}

function relationRow(edge) {
  return `<article class="list-row">
    <div><h3>${esc(edge.fromName)} <span class="relation-arrow" aria-label="связь с">→</span> ${esc(edge.toName)}</h3>
      <div class="metadata"><span>${esc(edge.type)}</span><time datetime="${esc(edge.date)}">${date(edge.date)}</time></div></div>
    ${sourceLink('Основание', edge.sourceId, edge.page)}
  </article>`;
}

function entitiesView(engine, state) {
  const entities = engine.entities();
  const edges = engine.relations(state.asOf);
  const selected = entities.find(entity => entity.id === state.entity) ?? entities[0];
  const relevant = edges.filter(edge => edge.from === selected?.id || edge.to === selected?.id);
  return `${title('Сущности', 'Участники расследования и их связи с документальными основаниями.')}
    <div class="filters">${snapshot(state, engine)}</div>
    <div class="workspace-grid">
      <section class="results"><div class="record-list">${entities.map(entity => `
        <button type="button" class="list-row entity-row" aria-pressed="${entity.id === selected?.id}"
          data-action="entity" data-id="${esc(entity.id)}">
          <span><strong>${esc(entity.name)}</strong><small>${esc(entity.type)}</small></span><span aria-hidden="true">→</span>
        </button>`).join('')}</div></section>
      <aside class="inspector">${selected ? panel(`<p class="eyebrow">${esc(selected.type)}</p>
        <h2 class="panel-title">${esc(selected.name)}</h2><p>${esc(selected.description)}</p>
        ${action('Показать на графе', 'show-graph', { id: selected.id }, 'button-secondary')}
        <div class="related-list">${relevant.map(relationRow).join('') || '<p>На эту дату связи не зафиксированы.</p>'}</div>`)
      : ''}</aside>
    </div>`;
}

function relationshipGraph(entities, edges, current) {
  const focus = entities.find(entity => entity.id === current) ?? entities[0];
  if (!focus) return '';
  const neighborIds = new Set(edges.flatMap(edge => edge.from === focus.id ? [edge.to] : edge.to === focus.id ? [edge.from] : []));
  const neighbors = entities.filter(entity => neighborIds.has(entity.id));
  const points = neighbors.map((entity, i) => {
    const angle = (2 * Math.PI * i) / neighbors.length - Math.PI / 2;
    return { entity, x: 50 + 34 * Math.cos(angle), y: 50 + 35 * Math.sin(angle) };
  });
  const point = ({ entity, x, y }, main = false) => `<button class="graph-node${main ? ' graph-focus' : ''}" type="button"
    data-action="entity" data-id="${esc(entity.id)}" style="--graph-x:${x}%;--graph-y:${y}%"
    ${main ? 'aria-pressed="true"' : ''}>${esc(entity.name)}</button>`;
  return `<div class="graph" aria-label="Граф связей">
    <svg class="graph-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${points.map(({ x, y }) => `<line x1="50" y1="50" x2="${x}" y2="${y}" vector-effect="non-scaling-stroke" />`).join('')}
    </svg>
    ${points.map(item => point(item)).join('')}
    ${point({ entity: focus, x: 50, y: 50 }, true)}
  </div>`;
}

function relationsView(engine, state) {
  const entities = engine.entities();
  const edges = engine.relations(state.asOf);
  const relevant = edges.filter(edge => edge.from === state.entity || edge.to === state.entity);
  return `${title('Связи', 'Выберите участника, чтобы пересобрать его окружение и проверить, откуда взялась каждая связь.')}
    <div class="filters"><label class="field"><span class="field-label">Участник</span><select name="entity">
    ${entities.map(entity => option(entity.id, entity.name, state.entity)).join('')}</select></label>${snapshot(state, engine)}</div>
    ${relationshipGraph(entities, edges, state.entity)}
    <div class="section-bar"><h2>Связи участника</h2><span class="result-count">${relevant.length}</span></div>
    <div class="record-list">${relevant.map(relationRow).join('') || empty('Связей нет', 'Измените дату или выберите другого участника.')}</div>`;
}

function evidenceList(event) {
  return `<ul class="evidence-list">${event.evidence.map(ref => `<li>
    ${sourceLink(ref.title + ' · ' + ref.label, ref.sourceId, ref.page)}
    ${ref.note ? `<p>${esc(ref.note)}</p>` : ''}
  </li>`).join('')}</ul>`;
}

function timelineView(engine, state) {
  const events = engine.events(state.asOf);
  const topics = new Map();
  for (const event of events) {
    if (!event.topic) continue;
    if (!topics.has(event.topic)) topics.set(event.topic, []);
    topics.get(event.topic).push(event);
  }
  const comparable = [...topics.values()].filter(group => group.length > 1 && group.some(event => event.status === 'disputed'));
  return `${title('Хронология', 'Когда произошло событие и какие основания уже были доступны к выбранной дате.')}
    <div class="filters">${snapshot(state, engine)}</div>
    ${state.asOf ? '<p class="metadata">Статусы показывают текущую редакционную оценку. Срез ограничивает доступные на выбранную дату документы.</p>' : ''}
    ${comparable.map(group => panel(`<h2 class="panel-title">Разночтения в источниках</h2>
      <div class="comparison-grid">${group.map(event => `<section>${status(event.status)}
        <h3>${esc(event.title)}</h3><p>${esc(event.description)}</p>${evidenceList(event)}</section>`).join('')}</div>`, 'comparison')).join('')}
    <div class="section-bar"><h2>События</h2><span class="result-count">${events.length}</span></div>
    <ol class="timeline-list">${events.map(event => `<li class="timeline-item">
      <time datetime="${esc(event.date)}">${date(event.date, event.datePrecision)}</time>
      <article class="panel"><div class="metadata">${status(event.status)}</div>
        <h3>${esc(event.title)}</h3><p>${esc(event.description)}</p>
        <details><summary>Основания · ${event.evidence.length}</summary>${evidenceList(event)}</details>
      </article>
    </li>`).join('')}</ol>${events.length ? '' : empty('Событий нет', 'Сдвиньте дату вперёд или сбросьте исторический срез.')}`;
}

function dossierView(engine, state) {
  const archived = state.reports.find(report => report.id === state.reportId);
  const items = archived ? archived.items : state.draft.map(ref => engine.citation(ref.sourceId, ref.page)).filter(Boolean);
  return `${state.localResearch
    ? title('Черновик досье', 'Соберите справку из фрагментов. Черновики сохраняются в текущем браузере. Выпущенные исследования доступны в журнале.')
    : title('Досье', 'Соберите справку из выбранных фрагментов и сохраните версию с цитатами.')}
    <div class="workspace-grid">
      <section class="results stack">
        ${archived ? panel(`<p class="eyebrow">Сохранённая версия</p><h2 class="panel-title">${esc(archived.title)}</h2>
          <p>${esc(archived.note) || 'Без примечания'}</p><p class="metadata">Срез · ${archived.asOf ? date(archived.asOf) : 'Все даты'}</p>
          <div class="toolbar">${action('К черновику', 'draft')}${action('Скачать Markdown', 'export', { id: archived.id }, 'button-primary')}</div>`)
          : `<form id="dossier-form" class="panel stack">
            <label class="field"><span class="field-label">Заголовок досье</span>
              <input name="title" value="${esc(state.draftTitle)}" maxlength="180" required></label>
            <label class="field"><span class="field-label">Вывод или заметка</span>
              <textarea name="note" rows="3" maxlength="4000" placeholder="Что следует из выбранных источников?">${esc(state.draftNote)}</textarea></label>
            <button type="submit" class="button button-primary"${items.length ? '' : ' disabled'}>Сохранить версию</button>
          </form>`}
        ${items.map(item => panel(`<div class="metadata">${badge('Версия ' + item.version)}<span>${esc(item.publisher)}</span><span>${esc(item.label)}${item.method === 'ocr' ? ' · OCR' : ''}</span></div>
          <h3 class="result-title">${sourceLink(item.title, item.sourceId, item.page)}</h3>
          <blockquote class="source-quote">${esc(item.text.slice(0, 320))}${item.text.length > 320 ? '…' : ''}</blockquote>
          ${archived ? '' : action('Убрать из досье', 'remove', { id: item.sourceId, page: item.page }, 'button-quiet')}`, 'dossier-item')).join('')
          || empty('Досье пока пустое', 'Добавьте фрагмент из поиска или откройте нужную страницу в источниках.')}
      </section>
      <aside class="inspector">${panel(`<h2 class="panel-title">Сохранённые версии</h2>
        ${state.reports.map(report => `<div class="list-row">${action(report.title, 'report', { id: report.id }, 'button-quiet')}
        <time datetime="${esc(report.createdAt)}">${date(report.createdAt.slice(0, 10))}</time></div>`).join('') || '<p>Сохранённых версий пока нет.</p>'}`)}</aside>
    </div>`;
}

export const views = {
  search: searchView, sources: sourcesView, entities: entitiesView,
  relations: relationsView, timeline: timelineView, dossier: dossierView
};

export function sourceDialog(engine, state, id, page) {
  const source = engine.source(id);
  const current = source?.pages.find(item => item.page === page);
  if (!current) return '';
  let artifactURL;
  if (source.artifact && source.digest) {
    artifactURL = apiURL('original/' + source.digest);
    if (current.artifactPage) artifactURL.hash = 'page=' + current.artifactPage;
  }
  return `<header class="source-modal-head">
    <p class="eyebrow">${esc(source.kind)} · ${esc(source.publisher)}</p>
    <h2 id="dialog-title">${esc(source.title)}</h2>
    <div class="metadata">${badge('Версия ' + source.version)}<span>Опубликовано ${date(source.published, source.publicationPrecision)}</span><span>Поступило ${date(source.received)}</span></div>
  </header>
  ${source.coverage ? `<p class="metadata">${esc(source.coverage)}</p>` : ''}
  <div class="toolbar source-pager">
    <label class="field"><span class="field-label">Страница или фрагмент</span><select name="page" data-id="${esc(id)}">
      ${source.pages.map(item => option(String(item.page), item.label, String(page))).join('')}
    </select></label>
    ${page > 1 ? action('←', 'open-source', { id, page: page - 1 }, 'button-quiet') : ''}
    ${page < source.pages.length ? action('→', 'open-source', { id, page: page + 1 }, 'button-quiet') : ''}
  </div>
  ${current.method === 'ocr' ? '<p class="metadata">Текст распознан автоматически. Сверьте цитату со сканом.</p>' : ''}
  <div class="source-text">${esc(current.text) || 'На этой странице нет извлекаемого текста.'}</div>
  <div class="toolbar source-footer">${addCitation(id, page, state)}
    ${artifactURL
      ? `<a class="button button-secondary" href="${esc(artifactURL.href)}" target="_blank" rel="noopener">Оригинал в архиве</a>`
      : action(source.local ? 'Скачать оригинал' : source.url ? 'Скачать выписку' : 'Скачать документ', 'original', { id })}
    ${/^https:\/\//.test(current.url ?? source.url ?? '') ? `<a class="button button-quiet" href="${esc(current.url ?? source.url)}" target="_blank" rel="noopener noreferrer">Публикация</a>` : ''}
    ${source.local ? action('Загрузить новую версию', 'import', { id }, 'button-quiet') : ''}
  </div>
  <div class="source-versions"><h3>История версий</h3>${engine.versions(id).filter(version => !state.asOf || version.received <= state.asOf || version.id === id).map(version =>
    version.id === id ? badge('Версия ' + version.version + ' · открыта')
      : sourceLink('Версия ' + version.version + ' · ' + date(version.received), version.id, 1)
  ).join(' ')}</div>`;
}
