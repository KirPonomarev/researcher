import { stances, verdicts } from './study.js';

const jobStates = {
  pending: 'Ожидает обработки',
  processing: 'В работе',
  running: 'В работе',
  completed: 'Завершён',
  done: 'Завершён',
  indexed: 'Проиндексирован',
  failed: 'Ошибка',
  expired: 'Истекло время обработки',
  superseded: 'Заменена новой попыткой',
  interrupted: 'Прервана'
};

const timeFormat = new Intl.DateTimeFormat('ru', {
  dateStyle: 'medium', timeStyle: 'short'
});
const countFormat = new Intl.NumberFormat('ru');

function esc(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

function time(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? `<time datetime="${esc(value)}">${esc(timeFormat.format(date))}</time>` : '';
}

function count(value) {
  return countFormat.format(Array.isArray(value) ? value.length : (value ?? 0));
}

function options(items, selected) {
  return Object.entries(items).map(([key, text]) =>
    `<option value="${esc(key)}"${key === selected ? ' selected' : ''}>${esc(text)}</option>`
  ).join('');
}

function pageOptions(sources) {
  return sources.filter(source => source.pages?.length).map(source =>
    `<optgroup label="${esc(source.title || source.id)}">
      ${source.pages.map((page, index) => {
        const number = page.page ?? page.number ?? index + 1;
        const label = page.label || 'Страница ' + number;
        return `<option value="${esc(source.id + '/' + number)}">${esc(label)}</option>`;
      }).join('')}
    </optgroup>`
  ).join('');
}

function evidenceChoices(evidence) {
  if (!evidence.length) return '<p>В текущей версии ещё нет привязанных источников.</p>';
  return `<fieldset class="panel stack">
      <legend>Свидетельства из предыдущей версии</legend>
      ${evidence.map(ref => `<label>
        <input type="checkbox" name="keep" value="${esc(ref.sourceId + '/' + ref.page)}" checked>
        ${esc(ref.title || ref.sourceId)} · ${esc(ref.label || 'Страница ' + ref.page)}
        <small class="metadata">${esc(stances[ref.stance] || ref.stance)}</small>
      </label>`).join('')}
    </fieldset>`;
}

export function reviewDialog(claim, sources, asOf) {
  const pageChoices = pageOptions(sources);
  return `<h2 id="dialog-title">Пересмотреть утверждение</h2>
    <p>${esc(claim.question || claim.statement)}</p>
    ${asOf ? `<p class="metadata">Открытый срез · ${esc(asOf)}</p>` : ''}
    <form id="review-form" class="stack" data-id="${esc(claim.id)}" data-revision="${esc(claim.revision)}">
      <label class="field"><span class="field-label">Новая оценка</span>
        <select name="verdict" required>${options(verdicts, claim.verdict)}</select>
      </label>
      <label class="field"><span class="field-label">Обоснование</span>
        <textarea name="reasoning" rows="4" required>${esc(claim.reasoning)}</textarea>
      </label>
      ${evidenceChoices(claim.evidence ?? [])}
      ${pageChoices ? `<fieldset class="panel stack">
        <legend>Добавить свидетельство</legend>
        <label class="field"><span class="field-label">Источник и фрагмент</span>
          <select name="addRef">
            <option value="">Не добавлять</option>${pageChoices}
          </select>
        </label>
        <label class="field"><span class="field-label">Роль свидетельства</span>
          <select name="stance">${options(stances, 'context')}</select>
        </label>
        <label class="field"><span class="field-label">Что показывает этот фрагмент</span>
          <input name="note" type="text">
        </label>
        <p class="metadata">Независимость определяется по связям источников в журнале. Учитывайте общий набор данных при оценке тезиса.</p>
      </fieldset>` : ''}
      <label class="field"><span class="field-label">Автор оценки</span>
        <input name="actor" type="text" maxlength="160" placeholder="По умолчанию локальный исследователь"></label>
      <p class="form-feedback" role="status"></p>
      <button type="submit" class="button button-primary">Сохранить новую версию</button>
    </form>`;
}

function jobTitle(job) {
  const source = job.source;
  return typeof source === 'object' && source
    ? (source.title || source.name || source.filename || source.id || job.id)
    : (source || job.id);
}

function jobRow(job) {
  const retryable = ['pending', 'failed'].includes(job.state);
  const attempts = job.attempts ?? [];
  const expected = job.expectedPages ?? job.expectedTotal ?? job.plan?.count;
  return `<li class="claim-evidence-row">
    <strong>${esc(jobTitle(job))}</strong>
    <div class="metadata">
      <span>${esc(jobStates[job.state] || job.state)}</span>
      ${job.pageCount == null ? '' : `<span>Фрагментов · ${count(job.pageCount)}${Number.isFinite(expected) ? ' из ' + count(expected) : ''}</span>`}
      ${time(job.updated)}
    </div>
    ${job.error ? `<p>${esc(job.error)}</p>` : ''}
    ${retryable || ['processing', 'running'].includes(job.state) ? `<button type="button" class="button button-small" data-action="resume-import"
      data-id="${esc(job.id)}">${job.state === 'failed' ? 'Повторить обработку' : ['processing', 'running'].includes(job.state) ? 'Возобновить в этой вкладке' : 'Продолжить обработку'}</button>` : ''}
    ${attempts.length ? `<details class="claim-disclosure">
      <summary>Попытки обработки <span class="claim-count">${count(attempts)}</span></summary>
      <ol class="operation-list">${attempts.map(attempt => `<li>
        <div class="operation-meta"><strong>${esc(jobStates[attempt.state ?? attempt.status] || attempt.state || attempt.status || 'Попытка')}</strong>
          ${time(attempt.startedAt ?? attempt.started ?? attempt.created)}${time(attempt.finishedAt ?? attempt.finished)}</div>
        ${attempt.error ? `<p>${esc(attempt.error)}</p>` : ''}
      </li>`).join('')}</ol>
    </details>` : ''}
  </li>`;
}

function reportRow(report) {
  return `<li class="claim-evidence-row">
    <div class="metadata">
      <strong>Сохранённое исследование</strong>
      ${time(report.created)}
    </div>
    ${report.digest ? `<p style="overflow-wrap:anywhere"><code>${esc(report.digest)}</code></p>` : ''}
    <button type="button" class="button button-small" data-action="download-study"
      data-id="${esc(report.id)}">Скачать</button>
  </li>`;
}

function queryRows(queries) {
  if (!Array.isArray(queries) || !queries.length) return '';
  return `<ul class="claim-revisions">
    ${queries.map(entry => {
      if (typeof entry === 'string') return `<li>${esc(entry)}</li>`;
      const text = entry.query ?? entry.text ?? '';
      return `<li>
        <strong>${esc(text)}</strong>
        <div class="metadata">
          ${entry.kind ? `<span>${esc(entry.kind)}</span>` : ''}
          ${entry.asOf ? `<span>Срез · ${esc(entry.asOf)}</span>` : ''}
          ${entry.count == null ? '' : `<span>Результаты · ${count(entry.count)}</span>`}
          ${time(entry.searchedAt ?? entry.created)}
        </div>
      </li>`;
    }).join('')}
  </ul>`;
}

export function coverageDialog(summary) {
  const { sources, fragments, originals, queries, reports = [], jobs = [] } = summary;
  return `<h2 id="dialog-title">Охват и журнал обработки</h2>
    <dl class="case-stats">
      <div><dt>Источники</dt><dd>${count(sources)}</dd></div>
      <div><dt>Фрагменты</dt><dd>${count(fragments)}</dd></div>
      <div><dt>Оригиналы</dt><dd>${count(originals)}</dd></div>
    </dl>
    <button type="button" class="button button-small" data-action="verify-workspace">Проверить хранилище</button>
    <section class="claim-evidence-group">
      <h3 class="panel-title">Обработка файлов <span class="claim-count">${count(jobs)}</span></h3>
      ${jobs.length ? `<ul>${jobs.map(jobRow).join('')}</ul>` : '<p>Заданий на обработку пока нет.</p>'}
    </section>
    <details class="claim-disclosure">
      <summary>Поисковые запросы <span class="claim-count">${count(queries)}</span></summary>
      ${queryRows(queries) || '<p>Подробная история запросов пока пуста.</p>'}
    </details>
    <section class="claim-evidence-group">
      <h3 class="panel-title">Выпуски <span class="claim-count">${count(reports)}</span></h3>
      ${reports.length ? `<ul>${reports.map(reportRow).join('')}</ul>` : '<p>Сохранённых выпусков пока нет.</p>'}
    </section>`;
}

export function verificationDialog(result) {
  const problems = Array.isArray(result.problems) ? result.problems : [];
  return `<h2 id="dialog-title">Проверка хранилища</h2>
    <p role="status">${result.ok ? 'Проверка пройдена.' : 'Обнаружены проблемы с целостностью.'} ${time(result.checkedAt)}</p>
    <dl class="case-stats">
      <div><dt>Источники</dt><dd>${count(result.sources)}</dd></div>
      <div><dt>Оригиналы</dt><dd>${count(result.originals)}</dd></div>
      <div><dt>Снимки</dt><dd>${count(result.snapshots)}</dd></div>
    </dl>
    ${problems.length ? `<ul class="operation-list">${problems.map(problem => `<li>${esc(problem)}</li>`).join('')}</ul>` : ''}
    <button type="button" class="button button-small" data-action="show-coverage">Вернуться к журналу</button>`;
}
