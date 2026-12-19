const verdicts = {
  supported: 'Подтверждено в границах данных',
  limited: 'Ограниченные основания',
  unproven: 'Недостаточно данных',
  refuted: 'Опровергнуто в границах данных',
  undefined: 'Зависит от определения'
};

const stances = {
  supports: 'Поддерживают утверждение',
  limits: 'Ограничивают вывод',
  refutes: 'Противоречат утверждению',
  context: 'Дают контекст'
};

const dates = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
});

function escape(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

function formatDate(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? dates.format(date).replace(/ г\.$/, '') : '';
}

function time(value) {
  const label = formatDate(value);
  return label ? `<time datetime="${escape(value)}">${escape(label)}</time>` : '';
}

function verdict(key) {
  const tone = Object.hasOwn(verdicts, key) ? key : 'unproven';
  return `<span class="claim-verdict claim-verdict-${tone}">${verdicts[tone]}</span>`;
}

function claimButton(claim, selected) {
  return `<li>
      <button type="button" class="claim-choice" data-action="claim" data-id="${escape(claim.id)}"
        aria-controls="claim-detail" aria-pressed="${selected}">
        <strong>${escape(claim.question || claim.statement)}</strong>
        ${verdict(claim.verdict)}
      </button>
    </li>`;
}

function sourceButton(item) {
  return `<button type="button" class="link-button" data-action="open-source"
      data-id="${escape(item.sourceId)}" data-page="${escape(item.page)}">
      ${escape(item.title || 'Открыть источник')}
    </button>`;
}

function evidenceRow(item) {
  const lineage = {
    dependent: 'Связан с другим источником',
    documented: 'Происхождение зафиксировано',
    unassessed: 'Происхождение не оценено'
  }[item.lineageStatus];
  return `<li class="claim-evidence-row">
      <div class="claim-citation">
        ${sourceButton(item)}
        ${item.label ? `<span class="claim-locator">${escape(item.label)}</span>` : ''}
      </div>
      ${item.note ? `<p>${escape(item.note)}</p>` : ''}
      ${item.publisher || item.independenceGroup || lineage || item.received ? `<div class="metadata">
        ${item.publisher ? `<span>${escape(item.publisher)}</span>` : ''}
        ${lineage ? `<span>${lineage}</span>` : ''}
        ${item.independenceGroup && item.independenceGroup !== item.lineageGroup ? `<span>Группа корпуса · ${escape(item.independenceGroup)}</span>` : ''}
        ${item.received ? `<span>В архиве с ${time(item.received)}</span>` : ''}
      </div>` : ''}
    </li>`;
}

function evidenceGroups(items) {
  if (!items.length) return '<p class="claim-empty">К этой версии пока не прикреплены источники.</p>';
  return Object.entries(stances).map(([key, title]) => {
    const group = items.filter(item => Object.hasOwn(stances, item.stance) ? item.stance === key : key === 'context');
    return group.length ? `<section class="claim-evidence-group">
        <h4>${title} <span class="claim-count">${group.length}</span></h4>
        <ul>${group.map(evidenceRow).join('')}</ul>
      </section>` : '';
  }).join('');
}

function revisions(entries, activeRevision) {
  if (!entries.length) return '';
  const ordered = [...entries].sort((a, b) => Number(b.revision) - Number(a.revision));
  return `<details class="claim-disclosure">
      <summary>История оценки <span class="claim-count">${ordered.length}</span></summary>
      <ol class="claim-revisions">
        ${ordered.map(entry => `<li>
          <div class="metadata">
            <strong>Версия ${escape(entry.revision)}</strong>
            ${time(entry.revisionDate)}
            ${entry.actor ? `<span>${escape(entry.actor)}</span>` : ''}
            ${entry.revision === activeRevision ? '<span>Открыта</span>' : ''}
          </div>
          ${verdict(entry.verdict)}
          ${entry.reasoning ? `<p>${escape(entry.reasoning)}</p>` : ''}
        </li>`).join('')}
      </ol>
    </details>`;
}

function claimDetail(claim, historical) {
  const items = claim.evidence ?? [];
  return `<article id="claim-detail" class="claim-detail" aria-labelledby="claim-title" tabindex="-1">
      <header class="claim-detail-head">
        <div class="metadata">
          ${claim.category ? `<span>${escape(claim.category)}</span>` : ''}
          ${claim.revision ? `<span>Версия ${escape(claim.revision)}</span>` : ''}
          ${time(claim.revisionDate)}
        </div>
        <h2 id="claim-title">${escape(claim.question || claim.statement)}</h2>
        ${claim.question && claim.question !== claim.statement ? `<p class="claim-statement">${escape(claim.statement)}</p>` : ''}
      </header>
      <section class="claim-assessment" aria-labelledby="claim-verdict-title">
        <div class="claim-assessment-head">
          <h3 id="claim-verdict-title" class="sr-only">Оценка утверждения</h3>
          ${verdict(claim.verdict)}
          ${historical ? '' : `<button type="button" class="button button-small" data-action="review-claim" data-id="${escape(claim.id)}">Пересмотреть</button>`}
        </div>
        ${claim.reasoning ? `<p>${escape(claim.reasoning)}</p>` : ''}
        ${claim.horizon ? `<p class="claim-horizon"><strong>Границы вывода</strong> ${escape(claim.horizon)}</p>` : ''}
      </section>
      <section class="claim-evidence" aria-labelledby="claim-evidence-title">
        <h3 id="claim-evidence-title">Свидетельства <span class="claim-count">${items.length}</span></h3>
        ${evidenceGroups(items)}
      </section>
      ${revisions(claim.history ?? [], claim.revision)}
    </article>`;
}

function method(study) {
  const protocol = study.protocol ?? [];
  const limitations = study.limitations ?? [];
  if (!protocol.length && !limitations.length && !study.snapshot) return '';
  return `<details class="claim-disclosure study-method">
      <summary>Протокол исследования</summary>
      ${study.snapshot ? `<p>Срез исходного корпуса · ${time(study.snapshot) || escape(study.snapshot)}</p>` : ''}
      ${protocol.length ? `<ol>${protocol.map(step => `<li>${escape(step)}</li>`).join('')}</ol>` : ''}
      ${limitations.length ? `<h3>Ограничения</h3><ul>${limitations.map(item => `<li>${escape(item)}</li>`).join('')}</ul>` : ''}
    </details>`;
}

export function renderEvidence(engine, state) {
  const study = engine.study ?? {};
  const asOf = state.asOf ?? '';
  const claims = engine.claims({ asOf });
  const selected = claims.find(claim => claim.id === (state.claimId ?? state.claim)) ?? claims[0];
  return `<div class="study-view">
      <header class="page-intro study-intro">
        <p class="eyebrow">Исследовательское дело</p>
        <h1 class="page-title">${escape(study.title || 'Доказательства')}</h1>
        ${study.question ? `<p class="page-description study-question">${escape(study.question)}</p>` : ''}
        ${study.scope ? `<p class="page-description study-scope">${escape(study.scope)}</p>` : ''}
      </header>
      <div class="study-toolbar">
        <div class="filters study-filters">
          <label class="field">Срез оценки
            <input type="date" name="asOf" value="${escape(asOf)}">
          </label>
          ${asOf ? '<button type="button" class="button button-quiet" data-action="clear-date">Текущий срез</button>' : ''}
        </div>
        <div class="toolbar study-actions">
          ${!asOf ? '<button type="button" class="button" data-view="lab">Лаборатория</button>' : ''}
          <button type="button" class="button button-quiet" data-action="show-coverage">Журнал и архив</button>
          ${claims.length ? '<button type="button" class="button button-primary" data-action="export-study">Выпустить досье</button>' : ''}
        </div>
      </div>
      <div class="study-layout">
        <section class="study-sidebar" aria-labelledby="claim-list-title">
          <div class="operation-heading">
            <h2 id="claim-list-title">Утверждения <span class="claim-count">${claims.length}</span></h2>
            ${!asOf && claims.length ? '<button type="button" class="button button-small" data-action="create-claim">Добавить</button>' : ''}
          </div>
          ${claims.length ? `<ul class="claim-choices">${claims.map(claim => claimButton(claim, claim.id === selected.id)).join('')}</ul>` : ''}
          ${method(study)}
        </section>
        ${selected ? claimDetail(selected, Boolean(asOf)) : `<div id="claim-detail" class="claim-empty">
          <h2>${asOf ? 'Нет оценок для этого среза' : 'Что вы хотите проверить?'}</h2>
          <p>${asOf ? 'Выберите более позднюю дату или откройте текущие оценки.'
    : 'Запишите первый тезис. Затем найдите фрагменты в источниках, оцените их и соберите досье.'}</p>
          ${asOf ? '' : `<div class="toolbar">
            <button type="button" class="button button-primary" data-action="create-claim">Создать утверждение</button>
            <button type="button" class="button" data-action="import">Добавить источник</button>
          </div>`}
        </div>`}
      </div>
    </div>`;
}
