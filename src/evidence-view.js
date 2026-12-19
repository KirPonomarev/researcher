import { collection } from './collection.js';
import { icon } from './workbench.js';

export const verdicts = {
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
        <h2 class="record-title" id="claim-title">${escape(claim.question || claim.statement)}</h2>
        ${claim.question && claim.question !== claim.statement ? `<p class="claim-statement">${escape(claim.statement)}</p>` : ''}
      </header>
      <div class="toolbar">
        ${historical ? '' : `<button type="button" class="button button-primary" data-action="open-plan" data-id="${escape(claim.id)}">К гипотезе</button>`}
        <button type="button" class="button" data-action="show-coverage">Журнал и архив</button>
        <button type="button" class="button" data-action="export-study">Выпустить досье</button>
      </div>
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
  if (!protocol.length && !limitations.length && !study.snapshot && !study.scope && !study.question) return '';
  return `<details class="claim-disclosure study-method">
      <summary>Протокол исследования</summary>
      ${study.question ? `<p>${escape(study.question)}</p>` : ''}
      ${study.scope ? `<p>${escape(study.scope)}</p>` : ''}
      ${study.snapshot ? `<p>Срез исходного корпуса · ${time(study.snapshot) || escape(study.snapshot)}</p>` : ''}
      ${protocol.length ? `<ol>${protocol.map(step => `<li>${escape(step)}</li>`).join('')}</ol>` : ''}
      ${limitations.length ? `<h3>Ограничения</h3><ul>${limitations.map(item => `<li>${escape(item)}</li>`).join('')}</ul>` : ''}
    </details>`;
}

export function renderEvidence(engine, state) {
  const study = engine.study ?? {};
  const asOf = state.asOf ?? '';
  const claims = engine.claims({ asOf });
  return collection({
    key:'evidence', title:'Доказательства', selected:state.claimId, filtered:Boolean(asOf),
    tools:asOf ? '' : `<button class="icon-btn" data-action="create-claim" title="Добавить тезис" aria-label="Добавить тезис">${icon('plus')}</button>`,
    rows:claims.map(c => ({id:c.id, title:c.category || c.question, subtitle:c.question || c.statement, meta:verdicts[c.verdict],
      leftover:'Версия '+c.revision, mark:'claim:'+c.id, keywords:c.statement, data:c})),
    filters:`<label class="field">Срез оценки<input type="date" name="asOf" value="${escape(asOf)}"></label>
      ${asOf ? '<button type="button" class="button button-quiet" data-action="clear-date">Текущий срез</button>' : ''}`,
    render:({data}) => claimDetail(data,Boolean(asOf)) + method(study),
    empty:`<div id="claim-detail" class="claim-empty">
      <h2>${asOf ? 'Нет оценок для этого среза' : 'Что вы хотите проверить?'}</h2>
      <p>${asOf ? 'Выберите более позднюю дату или откройте текущие оценки.' : 'Запишите первый тезис. Затем найдите фрагменты в источниках, оцените их и соберите досье.'}</p>
      <div class="toolbar">${asOf ? '<button class="button" data-action="clear-date">Текущий срез</button>' :
        '<button class="button button-primary" data-action="create-claim">Создать утверждение</button><button class="button" data-action="import">Добавить источник</button>'}
      </div></div>`
  });
}
