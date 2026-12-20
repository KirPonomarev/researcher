import { esc, action } from './views.js';

const routes = { archive: 'Локальный архив', search: 'Europe PMC · публикации',
  citations: 'Кто цитирует работу · PMID', references: 'Список литературы · PMID', feed: 'RSS / Atom' };
const stamp = date => new Date(date).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const label = (id, task, value) => `<button type="button" class="button button-small" data-lab="${task}" data-id="${esc(id)}">${value}</button>`;

function candidate({ id, content: item, sourceId }) {
  return `<article class="lab-item">
    <h3>${esc(item.title)}</h3>
    <p class="lab-muted">${esc([item.provider, item.publisher, item.published, item.doi].filter(Boolean).join(' · '))}</p>
    ${item.warning ? `<p class="lab-warning">Проверьте исправления и статус публикации. ${esc(item.corrections.join(' · '))}</p>` : ''}
    ${sourceId ? '<p class="lab-warning">Изменились сведения о работе из архива.</p>' : ''}
    ${item.summary ? `<details><summary>Аннотация или описание</summary><p>${esc(item.summary)}</p></details>` : ''}
    <div class="toolbar">${label(id,'screen','Рассмотреть')}
    ${/^https:\/\//i.test(item.url ?? '') ? `<a target="_blank" rel="noopener noreferrer" href="${esc(item.url)}">Открыть публикацию ↗</a>` : ''}</div>
  </article>`;
}

export function screenDialog(record) {
  return `<h2 id="dialog-title">Отбор публикации</h2><p>${esc(record.content.title)}</p>
    <p>В архив попадёт библиографическая карточка. Полный текст и роль в доказательствах проверяются отдельно.</p>
    <form data-labform="screen" data-id="${esc(record.id)}">
      <label class="field">Решение<select name="decision"><option value="included">Добавить в архив</option>
      <option value="excluded">Исключить из отбора</option></select></label>
      <label class="field">Основание<textarea name="reason" maxlength="1200" required></textarea></label>
      <div class="form-feedback" role="alert"></div><button class="button button-primary">Сохранить отбор</button>
    </form>`;
}

export async function feedInput(file) {
  if (!file?.size || file.size > 2000000) throw new Error('Выберите XML-файл до 2 МБ.');
  const raw = await file.text();
  if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('Декларации DTD не поддерживаются.');
  const doc = new DOMParser().parseFromString(raw, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Ошибка разбора XML.');
  const items = [...doc.querySelectorAll('item,entry')].map(entry => {
    const read = selector => entry.querySelector(selector)?.textContent?.trim() || '';
    return { title: read('title'), url: entry.querySelector('link')?.getAttribute('href') || read('link'),
      authorString: read('author'), pubYear: read('published,updated,pubDate').match(/\d{4}/)?.[0],
      abstractText: read('description,summary,content'), doi: read('doi') };
  });
  if (!items.length || items.length > 100) throw new Error('Поддерживается от 1 до 100 записей RSS или Atom.');
  return { route:'feed', query:file.name, items };
}

export function monitorView(data, discovery = '') {
  const pending = data.items.filter(item => item.state === 'pending');
  const screened = data.items.filter(item => item.state !== 'pending');
  return `<div class="lab study-view">
    <header class="lab-head"><h1>Мониторинг</h1>${label('','refresh','Обновить')}</header>
    <p class="page-description">Находите новые работы, проверяйте поправки и сохраняйте причины отбора.</p>
    <form data-labform="discover" class="lab-query">
      <div class="lab-search"><label class="field">Где искать<select name="route" data-lab-field="route">
        ${Object.entries(routes).filter(([id]) => id !== 'feed').map(([id, name]) => `<option value="${id}"${discovery && id === 'search' ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
        <label class="field">Запрос или PMID<input name="query" value="${esc(discovery)}" maxlength="256" placeholder="Ключевое слово или фраза" required></label>
        <label class="field">Повторять<select name="intervalMin"><option value="0">Один раз</option>
          <option value="15">Каждые 15 минут</option><option value="60">Каждый час</option>
          <option value="360">Каждые 6 часов</option><option value="1440">Каждый день</option></select></label>
        <button type="submit" class="button button-primary">Искать</button></div>
      <label ${discovery ? '' : 'hidden'} data-consent><input type="checkbox" name="consent" ${discovery ? 'required' : ''}> Разрешаю отправлять этот запрос в Europe PMC с выбранной периодичностью</label>
      <label hidden data-rerun><input type="checkbox" name="rerun"> Перепроверять связанные тезисы при новых совпадениях, включая первый поиск</label>
      <div class="form-feedback" role="alert"></div>
    </form>
    <details class="lab-fold"><summary>Импорт RSS или Atom из файла</summary>
      <form data-labform="feed" class="toolbar"><input required type="file" name="feed" aria-label="Файл ленты" accept=".xml,.rss,.atom">
      <button class="button">Загрузить ленту</button><div class="form-feedback" role="alert"></div></form></details>
    <div class="lab-split monitor-grid">
      <section><h2>На рассмотрении · ${pending.length}</h2>
      ${pending.map(candidate).join('') || '<p class="lab-muted">Очередь пуста. Поиск в каталоге возвращает до 25 записей. Поиск по архиву отражается в журнале справа.</p>'}
      ${screened.length ? `<details class="lab-fold"><summary>Решения по материалам · ${screened.length}</summary>
        ${screened.map(r => `<p>${r.state === 'included' ? 'Добавлено' : 'Исключено'} · ${esc(r.content.title)}<br>${esc(r.reason)}</p>`).join('')}</details>` : ''}</section>
      <aside><h2>Расписание</h2>
        <p class="lab-muted">Проверки идут, пока работает локальное приложение. После перезапуска откройте нужное дело.</p>
        ${data.watches.map(w => `<div class="lab-item"><strong>${esc(w.query)}</strong> · ${esc(routes[w.route])}
          <p>${w.enabled ? 'Следующая проверка ' + esc(stamp(w.nextAt)) + ' · каждые ' + w.intervalMin + ' мин.' : 'На паузе'}</p>
          ${w.enabled ? label(w.id,'pause','Приостановить') : label(w.id,'prefill','Настроить заново')}</div>`).join('')}
        <h2>Журнал поиска</h2>
        ${data.events.map((event,i) => `<details class="lab-fold" ${!i ? 'open' : ''}>
          <summary>${esc(event.query)} · ${esc(stamp(event.occurredAt))}</summary>
          <p>${esc(routes[event.route] ?? event.route)} · ${event.error ? esc(event.error) : event.route === 'archive' ?
            'Фрагментов до лимита 500 — ' + event.screened : 'Найдено ' + event.total + ', просмотрено ' + event.screened + ', добавлено ' + event.added + ', дублей ' + event.duplicates}</p>
          ${event.runId ? label(event.runId,'history','Открыть проверку тезисов') : ''}
          ${event.route === 'archive' ? event.hits.slice(0, 15).map(hit => action(hit.title + ' · ' + hit.label,'open-source',
            {id:hit.id,page:hit.page},'lab-ref')).join('') : ''}
        </details>`).join('') || '<p class="lab-muted">Пока нет запросов.</p>'}
      </aside>
    </div>
  </div>`;
}
