import { esc } from './views.js';

const actionLabels = {
  question: 'Открытый вопрос',
  selected: 'Отбор источника',
  excluded: 'Исключение источника',
  observation: 'Наблюдение',
  coverage: 'Охват корпуса',
  'claim-created': 'Создание утверждения',
  'claim-reviewed': 'Пересмотр утверждения',
  'source-linked': 'Связь источников',
  'created-claim': 'Создание утверждения',
  reviewed: 'Пересмотр утверждения',
  linked: 'Связь источников'
};

const relationLabels = {
  cites: 'Цитирует',
  corrects: 'Исправляет',
  'derived-from': 'Использует данные',
  'same-dataset': 'Тот же набор данных'
};

const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
function time(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? `<time datetime="${esc(value)}">${esc(dateFormat.format(date))}</time>` : '';
}

function submit(label) {
  return `<p class="form-feedback" role="status"></p><button class="button button-primary" type="submit">${esc(label)}</button>`;
}

function options(items) {
  return items.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('');
}

function sourceOptions(sources) {
  return options(sources.map(source => [source.id, source.title || source.id]));
}

export function welcomeView(workspaces = []) {
  return `<article class="study-view welcome-view">
    <header class="page-intro study-intro">
      <h1 class="page-title">Исследования</h1>
      <p class="page-description">Поставьте вопрос, соберите источники и сохраните выводы с точными ссылками на материалы.</p>
    </header>
    <div class="toolbar">
      <button type="button" class="button button-primary" data-action="create-workspace">Новое исследование</button>
      <button type="button" class="button" data-action="restore-workspace">Восстановить из копии</button>
    </div>
    ${workspaces.length ? `<section class="operation-section" aria-label="Доступные исследования">
      ${entryList(workspaces, item => `<li><button type="button" class="link-button" data-action="select-workspace"
        data-id="${esc(item.id)}">${esc(item.title)}</button>
        ${item.question ? `<p>${esc(item.question)}</p>` : ''}</li>`, '')}
    </section>` : ''}
  </article>`;
}

export function workspaceForm() {
  return `<h2 id="dialog-title">Новое исследование</h2>
    <p>Поставьте вопрос и определите границы дела. Документы и оценки можно добавлять по ходу работы.</p>
    <form id="workspace-form" class="stack">
      <label class="field"><span class="field-label">Название дела</span>
        <input name="title" type="text" maxlength="160" required autofocus></label>
      <label class="field"><span class="field-label">Исследовательский вопрос</span>
        <textarea name="question" rows="2" maxlength="1200" required></textarea></label>
      <label class="field"><span class="field-label">Область исследования</span>
        <textarea name="scope" rows="2" maxlength="2000" placeholder="Например, период и границы поиска"></textarea></label>
      <details class="claim-disclosure"><summary>Протокол и ограничения</summary>
        <div class="stack disclosure-fields">
          <label class="field"><span class="field-label">Шаги проверки</span>
            <textarea name="protocol" rows="3" maxlength="4000" placeholder="Один шаг на строку"></textarea></label>
          <label class="field"><span class="field-label">Известные ограничения</span>
            <textarea name="limitations" rows="2" maxlength="4000" placeholder="Одно ограничение на строку"></textarea></label>
        </div>
      </details>
      ${submit('Создать исследование')}
    </form>`;
}

export function claimForm() {
  return `<h2 id="dialog-title">Новое утверждение</h2>
    <p>Сформулируйте тезис так, чтобы отделить наблюдение от объяснения. Первая оценка останется открытой для проверки.</p>
    <form id="claim-form" class="stack">
      <label class="field"><span class="field-label">Вопрос карточки</span>
        <input name="question" type="text" maxlength="500" required autofocus></label>
      <label class="field"><span class="field-label">Проверяемое утверждение</span>
        <textarea name="statement" rows="3" maxlength="2000" required></textarea></label>
      <label class="field"><span class="field-label">Категория</span>
        <input name="category" type="text" maxlength="120" placeholder="Например, наблюдение или гипотеза"></label>
      <label class="field"><span class="field-label">Границы вывода</span>
        <textarea name="horizon" rows="2" maxlength="2000" placeholder="К какой выборке или периоду относится утверждение?"></textarea></label>
      <label class="field"><span class="field-label">Начальная заметка</span>
        <textarea name="reasoning" rows="2" maxlength="5000" placeholder="Что именно предстоит проверить?"></textarea></label>
      ${submit('Создать утверждение')}
    </form>`;
}

export function lineageForm(sources) {
  return `<h2 id="dialog-title">Связать источники</h2>
    <p>Укажите связь между работами. Общий набор данных и производные материалы учитываются при оценке независимости свидетельств.</p>
    <form id="lineage-form" class="stack">
      <label class="field"><span class="field-label">Исходная запись</span>
        <select name="sourceId" autofocus required><option value="">Выберите источник</option>${sourceOptions(sources)}</select></label>
      <label class="field"><span class="field-label">Тип связи</span>
        <select name="relation" required>${options(Object.entries(relationLabels))}</select></label>
      <label class="field"><span class="field-label">Связанный источник</span>
        <select name="targetId" required><option value="">Выберите источник</option>${sourceOptions(sources)}</select></label>
      <label class="field"><span class="field-label">Основание связи</span>
        <textarea name="note" rows="3" maxlength="3000" required placeholder="Например, где указан общий набор наблюдений"></textarea></label>
      ${submit('Сохранить связь')}
    </form>`;
}

export function journalForm(sources, claims, selectedId) {
  const kinds = Object.entries(actionLabels).slice(0, 5);
  const refs = sources.map(source => `<optgroup label="${esc(source.title || source.id)}">
      ${options([[source.id, 'Источник целиком'], ...(source.pages ?? []).map(page => [source.id + '/' + page.page, page.label || 'Страница ' + page.page])])}
    </optgroup>`).join('');
  return `<h2 id="dialog-title">Запись исследования</h2>
    <form id="journal-form" class="stack">
      <label class="field"><span class="field-label">Тип записи</span>
        <select name="kind" autofocus>${options(kinds)}</select></label>
      <label class="field"><span class="field-label">Что зафиксировать</span>
        <textarea name="note" rows="4" maxlength="5000" required placeholder="Решение, наблюдение или вопрос для проверки"></textarea></label>
      ${sources.length ? `<label class="field"><span class="field-label">Связанный источник или фрагмент</span>
        <select name="sourceRef"><option value="">Без источника</option>${refs}</select></label>` : ''}
      ${claims.length ? `<label class="field"><span class="field-label">Связанное утверждение</span>
        <select name="claimId"><option value="">Без утверждения</option>
          ${claims.map(claim => `<option value="${esc(claim.id)}"${claim.id === selectedId ? ' selected' : ''}>${esc(claim.question || claim.statement)}</option>`).join('')}
        </select></label>` : ''}
      ${submit('Добавить запись')}
    </form>`;
}

export function restoreForm() {
  return `<h2 id="dialog-title">Восстановить из копии</h2>
    <p>Импорт создаст отдельное исследование с материалами и выпусками из файла. Перед восстановлением приложение проверит архив.</p>
    <form id="restore-form" class="stack">
      <label class="field"><span class="field-label">Файл резервной копии</span>
        <input type="file" name="archive" accept=".json,application/json" required autofocus></label>
      ${submit('Восстановить исследование')}
    </form>`;
}

function entryList(items, template, empty) {
  return items.length
    ? `<ol class="operation-list">${items.map(template).join('')}</ol>`
    : `<p class="section-empty">${esc(empty)}</p>`;
}

function journalRow(entry, sources, claims) {
  const title = sources.get(entry.sourceId);
  const relatedClaim = claims.get(entry.claimId);
  return `<li>
    <div class="operation-meta"><strong>${esc(actionLabels[entry.kind] || entry.kind)}</strong>
      ${time(entry.createdAt ?? entry.created ?? entry.at)}${entry.actor ? `<span>${esc(entry.actor)}</span>` : ''}</div>
    <p>${esc(entry.note ?? entry.detail)}</p>
    ${title ? entry.page
    ? `<button type="button" class="link-button" data-action="open-source" data-id="${esc(entry.sourceId)}" data-page="${esc(entry.page)}">${esc(title)} · фрагмент ${esc(entry.page)}</button>`
    : `<p class="metadata">Источник · ${esc(title)}</p>` : ''}
    ${relatedClaim ? `<p class="metadata">Утверждение · ${esc(relatedClaim)}</p>` : ''}
  </li>`;
}

function lineageRow(entry, sources) {
  const start = entry.sourceId ?? entry.fromId;
  const end = entry.targetId ?? entry.toId;
  const relation = entry.relation ?? entry.kind;
  return `<li>
    <div class="operation-meta"><span>${esc(sources.get(start) || start)}</span>
      <strong>${esc(relationLabels[relation] || relation)}</strong>
      <span>${esc(sources.get(end) || end)}</span></div>
    ${entry.note ? `<p>${esc(entry.note)}</p>` : ''}
    ${entry.origin === 'seed' ? '<p class="metadata">Импортировано из корпуса</p>' : ''}
  </li>`;
}

export function renderJournal(engine, state, overview) {
  const sourceRows = engine.sources();
  const sources = new Map(sourceRows.map(source => [source.id, source.title]));
  const claims = new Map(engine.claims().map(claim => [claim.id, claim.question || claim.statement]));
  const data = overview.data;
  const status = overview.error
    ? `<div class="panel operation-notice"><p>${esc(overview.error)}</p><button type="button" class="button button-small" data-action="refresh-overview">Повторить</button></div>`
    : !data ? '<p class="section-empty" role="status">Загружаем журнал…</p>' : '';
  return `<article class="study-view">
      <header class="page-intro study-intro">
        <h1 class="page-title">Рабочий журнал</h1>
        <p class="page-description">Ход проверки, происхождение материалов и сохранённые результаты этого дела.</p>
      </header>
      <div class="toolbar journal-toolbar">
        <button type="button" class="button button-primary" data-action="log-action">Добавить запись</button>
        <button type="button" class="button" data-action="show-coverage">Охват и обработка</button>
      </div>
      ${status}
      ${data ? `<div class="journal-grid">
        <section class="operation-section" aria-labelledby="journal-entries-title">
          <h2 id="journal-entries-title">Записи исследования</h2>
          ${entryList(data.actions ?? [], entry => journalRow(entry, sources, claims), 'Здесь появятся причины отбора материалов, наблюдения и открытые вопросы.')}
        </section>
        <div class="journal-side">
          <section class="operation-section" aria-labelledby="journal-lineage-title">
            <div class="operation-heading"><h2 id="journal-lineage-title">Происхождение источников</h2>
              ${sourceRows.length > 1 ? '<button type="button" class="button button-small" data-action="link-source">Связать</button>' : ''}</div>
            ${entryList(data.lineage?.links ?? (Array.isArray(data.lineage) ? data.lineage : []), entry => lineageRow(entry, sources), sourceRows.length > 1 ? 'Добавьте связь, если источники используют одни данные или исправляют друг друга.' : 'Добавьте два источника, чтобы зафиксировать их связь.')}
          </section>
          <section class="operation-section" aria-labelledby="journal-backup-title">
            <h2 id="journal-backup-title">Резервная копия</h2>
            <p class="metadata">Перенесите оригиналы, журнал, утверждения и выпуски в отдельное дело.</p>
            <div class="toolbar">
              <button type="button" class="button button-small" data-action="backup-workspace">Скачать копию</button>
              <button type="button" class="button button-small" data-action="restore-workspace">Восстановить</button>
            </div>
          </section>
        </div>
      </div>` : ''}
    </article>`;
}

const capabilities = {
  'llm-review': { title: 'Внутренний LLM', stage: 'Черновики вопросов, выдержек и плана проверки.' },
  'vps-research': { title: 'Удалённый исполнитель на VPS', stage: 'Выполнение задач в отдельном окружении и получение результатов.' },
  'telegram-discovery': { title: 'Агент исследования Telegram', stage: 'Дополнительные источники и связанные сообщения для проверки.' }
};

export function renderIntegrations(overview) {
  const payload = overview.data?.ports;
  const ports = Array.isArray(payload) ? payload : Object.entries(payload ?? {}).map(([id, value]) => ({ id, ...value }));
  const items = ports.length ? ports : Object.keys(capabilities).map(id => ({ id, status: 'disabled' }));
  return `<article class="study-view">
    <header class="page-intro study-intro">
      <h1 class="page-title">Интеграции</h1>
      <p class="page-description">Исследование работает на этом компьютере. Литературный поиск Europe PMC доступен в мониторинге по разрешению.</p>
    </header>
    <dl class="capability-list">
      ${items.map(port => {
        const id = port.id ?? port.kind ?? port.key;
        const title = port.title || capabilities[id]?.title || id;
        const description = port.stage || capabilities[id]?.stage;
        return `<div class="capability-row">
          <dt><strong>${esc(title)}</strong><span class="capability-status">${port.enabled ? 'Настроено' : 'Выключено'}</span></dt>
          <dd>
            ${description ? `<p>${esc(description)}</p>` : ''}
            ${port.scope ? `<p class="metadata">Область доступа · ${esc(port.scope)}</p>` : ''}
            ${Object.hasOwn(capabilities, id) ? `<button type="button" class="button button-small" data-action="preview-port" data-id="${esc(id)}">Локальный пример</button>` : ''}
          </dd>
        </div>`;
      }).join('')}
    </dl>
    <p class="section-empty">Локальный импорт, поиск, оценка свидетельств и выпуск досье доступны без подключений.</p>
  </article>`;
}

export function portPreviewDialog(result) {
  const { port, items = [] } = result;
  return `<h2 id="dialog-title">${esc(capabilities[port]?.title || 'Пример интеграции')}</h2>
    <p>Пример ответа на локальных тестовых данных.</p>
    <section class="operation-section" aria-label="Предложения для проверки">
      <h3>На проверку исследователю</h3>
      ${entryList(items, item => `<li><strong>${esc(item.title)}</strong><p>${esc(item.summary)}</p></li>`,
    'В этом примере нет новых предложений.')}
    </section>
    <p class="metadata">Предложения доступны для просмотра.</p>`;
}
