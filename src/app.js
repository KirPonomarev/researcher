import initSqlite from '../vendor/sqlite/index.mjs';
import { ResearchIndex } from './engine.js';
import { openStorage } from './storage.js';
import { extractPages, inspectFile } from './import.js';
import { esc, sourceDialog, views } from './views.js';

const root = document.querySelector('#view-root');
const dialog = document.querySelector('#dialog');
const dialogBody = document.querySelector('#dialog-body');
const appStatus = document.querySelector('#app-status');
const toast = document.querySelector('#toast');

let engine;
let storage;
let toastTimer;
let dialogSource;
let importBusy = false;
const importedFiles = new Map();
const state = {
  query: '', kind: '', asOf: '', entity: '', draft: [], draftTitle: '', draftNote: '', reports: [], reportId: ''
};

const view = () => {
  const name = location.hash.slice(1).split('/')[0];
  return Object.hasOwn(views, name) ? name : 'search';
};
const today = () => new Date().toISOString().slice(0, 10);
const workspaceState = () => ({
  draft: state.draft, draftTitle: state.draftTitle, draftNote: state.draftNote, reports: state.reports
});

function announce(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 4300);
}

function persist() {
  if (!storage) return;
  storage.put('workspace', 'current', workspaceState()).catch(() => {
    announce('Браузер не смог сохранить изменения. Скачайте досье перед закрытием.');
  });
}

function updateStatus() {
  const navButton = document.querySelector('.navigation [data-view="dossier"]');
  if (navButton) navButton.setAttribute('aria-label', 'Досье, фрагментов ' + state.draft.length);
  const local = importedFiles.size;
  appStatus.textContent = storage
    ? (local ? 'Локальных источников · ' + local : 'Демонстрационная база')
    : 'Временная сессия';
}

function render(focus = false) {
  if (!engine) return;
  const current = view();
  root.innerHTML = views[current](engine, state);
  for (const button of document.querySelectorAll('.navigation button[data-view]')) {
    if (button.dataset.view === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  updateStatus();
  if (focus) {
    root.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function navigate(current) {
  if (dialog.open) dialog.close();
  if (location.hash === '#' + current) render(true);
  else location.hash = current;
}

function refreshFrom(target) {
  const details = target.dataset;
  const index = [...root.querySelectorAll('[data-action]')].indexOf(target);
  render();
  if (details.id && details.action) {
    const next = [...root.querySelectorAll('[data-action]')].find(button =>
      button.dataset.id === details.id
      && button.dataset.page === details.page
      && (button.dataset.action === details.action || ['add', 'remove'].includes(button.dataset.action)));
    if (next) {
      next.focus({ preventScroll: true });
      return;
    }
  }
  if (index >= 0) root.querySelectorAll('[data-action]')[index]?.focus({ preventScroll: true });
}

function openDialog(html, source = null, focusSelector = null) {
  dialogSource = source;
  const already = dialog.open;
  dialogBody.innerHTML = html;
  if (!already) dialog.showModal();
  else if (focusSelector) dialogBody.querySelector(focusSelector)?.focus({ preventScroll: true });
  else if (source) dialogBody.querySelector('select[name="page"]')?.focus({ preventScroll: true });
}

function openSource(id, page, focusSelector) {
  const html = sourceDialog(engine, state, id, page);
  if (!html) {
    announce('Фрагмент не найден.');
    return;
  }
  openDialog(html, { id, page }, focusSelector);
}

function openGuide() {
  openDialog(`<h2 id="dialog-title">Как пользоваться</h2>
    <p>Откройте демонстрационное дело о покупке Северного терминала. Документы и участники вымышлены.</p>
    <ol class="guide-list">
      <li>Найдите «терминал» или фразу <code>"переход доли"</code>. Кавычки ищут точное сочетание.</li>
      <li>Откройте документ, сверьтесь с фрагментом и добавьте его в досье.</li>
      <li>В хронологии выберите 5 марта, затем 19 марта, чтобы увидеть, какие свидетельства появились позже.</li>
      <li>Сопоставьте заявления и документы, сохраните справку и скачайте её.</li>
    </ol>
    <p>Загруженные документы, черновик и сохранённые версии доступны в этом браузере. Для передачи справки используйте скачивание Markdown.</p>`);
}

function openImport(previousId) {
  if (importBusy) return;
  const previous = previousId && engine.source(previousId);
  if (previous && engine.versions(previous.id)[0].id !== previous.id) {
    announce('Откройте последнюю версию документа для обновления.');
    return;
  }
  openDialog(`<h2 id="dialog-title">${previous ? 'Новая версия источника' : 'Добавить источник'}</h2>
    <p>TXT, MD и PDF до 10 МБ. Текст и сканы обрабатываются в браузере.</p>
    <form id="import-form" class="stack" data-previous="${esc(previous?.id)}">
      <label class="field"><span class="field-label">Файл</span><input type="file" name="file" accept=".txt,.md,.pdf" required></label>
      <label class="field"><span class="field-label">Название</span><input name="title" value="${esc(previous?.title)}" maxlength="160" placeholder="По умолчанию имя файла"></label>
      <label class="field"><span class="field-label">Автор или издатель</span><input name="publisher" value="${esc(previous?.publisher)}" maxlength="120" placeholder="Локальный источник"></label>
      <label class="field"><span class="field-label">Дата публикации</span><input type="date" name="published" value="${today()}" required></label>
      <p class="form-feedback" role="status"></p>
      <button class="button button-primary" type="submit">Импортировать</button>
    </form>`);
}

async function submitImport(form) {
  if (importBusy) return;
  const feedback = form.querySelector('.form-feedback');
  const button = form.querySelector('button[type="submit"]');
  const values = new FormData(form);
  const file = values.get('file');
  button.disabled = true;
  feedback.textContent = 'Извлекаем текст и строим индекс…';
  importBusy = true;
  try {
    const info = await inspectFile(file);
    const duplicate = engine.findDuplicate(info.digest);
    if (duplicate) {
      feedback.textContent = 'Этот файл уже в базе · ' + duplicate.title;
      return;
    }
    const previous = form.dataset.previous && engine.source(form.dataset.previous);
    const pages = await extractPages(info, ({ page, total, status, progress }) => {
      const percent = status === 'ocr-recognize' && Number.isFinite(progress) ? ' · ' + Math.round(progress * 100) + '%' : '';
      feedback.textContent = 'Распознаём скан · страница ' + page + ' из ' + total + percent;
    });
    const source = {
      id: 'local-' + info.digest,
      title: (values.get('title').trim() || file.name).slice(0, 160),
      publisher: values.get('publisher').trim() || 'Локальный источник',
      kind: previous?.kind ?? 'Файл пользователя',
      published: values.get('published'),
      received: today(),
      filename: file.name,
      local: true,
      digest: info.digest,
      version: (previous?.version ?? 0) + 1,
      previousId: previous?.id,
      pages
    };
    const previousRecord = importedFiles.get(source.id);
    if (previousRecord) return;
    if (storage) await storage.put('imports', source.id, { source, file });
    engine.addSource(source);
    importedFiles.set(source.id, { source, file });
    state.asOf = '';
    state.kind = '';
    render();
    if (dialog.open && dialogBody.contains(form)) openSource(source.id, 1);
    announce(storage ? 'Источник добавлен и доступен в поиске.' : 'Источник добавлен на время сессии.');
  } catch (error) {
    feedback.textContent = error.message || 'Импорт не удался.';
  } finally {
    importBusy = false;
    button.disabled = false;
  }
}

function download(filename, blob) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

function original(id) {
  const local = importedFiles.get(id);
  const source = engine.source(id);
  if (!source) return;
  if (local?.file) {
    download(source.filename, local.file);
    return;
  }
  const lines = [
    source.title, 'Вымышленный документ для демонстрации', source.publisher,
    'Опубликован ' + source.published + ' · Версия ' + source.version,
    ...source.pages.map(page => page.label + '\n\n' + page.text)
  ];
  download(source.id + '.txt', new Blob([lines.join('\n\n')], { type: 'text/plain;charset=utf-8' }));
}

function markDraft(id, page, add, target) {
  if (add && !state.draft.some(ref => ref.sourceId === id && ref.page === page) && engine.citation(id, page)) {
    state.draft = [...state.draft, { sourceId: id, page }];
    announce('Фрагмент добавлен в досье.');
  } else if (!add) {
    state.draft = state.draft.filter(ref => !(ref.sourceId === id && ref.page === page));
    announce('Фрагмент убран из досье.');
  }
  persist();
  if (dialogSource) {
    render();
    openSource(dialogSource.id, dialogSource.page, '.citation-action');
  } else refreshFrom(target);
}

function saveReport(form) {
  const formData = new FormData(form);
  const title = formData.get('title').trim();
  if (!title) {
    form.elements.title.setCustomValidity('Введите название досье.');
    form.reportValidity();
    return;
  }
  const items = state.draft.map(ref => engine.citation(ref.sourceId, ref.page)).filter(Boolean);
  if (!items.length) return;
  const report = {
    id: crypto.randomUUID(), title, note: formData.get('note').trim(), items,
    asOf: state.asOf, createdAt: new Date().toISOString()
  };
  state.reports = [report, ...state.reports];
  state.reportId = report.id;
  persist();
  render(true);
  announce('Версия досье сохранена.');
}

function exportReport(id) {
  const report = state.reports.find(item => item.id === id);
  if (!report) return;
  const inline = value => String(value).replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
  const protectedLines = value => String(value).split('\n').map(line => '> ' + inline(line)).join('\n');
  const markdown = [
    '# ' + inline(report.title),
    'Сохранено ' + report.createdAt + (report.asOf ? ' · Срез ' + report.asOf : ''),
    report.note ? protectedLines(report.note) : '',
    '## Источники и выдержки',
    ...report.items.map((item, i) => [
      `### ${i + 1}. ${inline(item.title)}`,
      `${inline(item.publisher)} · ${inline(item.label)} · версия ${item.version}`,
      `Опубликован ${item.published} · поступил ${item.received} · источник ${inline(item.sourceId)}`,
      item.digest ? 'SHA-256 · ' + item.digest : '',
      item.method === 'ocr' ? 'Машинное распознавание текста. Сверьте выдержку с оригиналом.' : '',
      protectedLines(item.text)
    ].filter(Boolean).join('\n\n'))
  ].filter(Boolean).join('\n\n');
  download('researcher-dossier-' + report.createdAt.slice(0, 10) + '.md',
    new Blob([markdown + '\n'], { type: 'text/markdown;charset=utf-8' }));
}

document.addEventListener('click', event => {
  const target = event.target.closest('button[data-action],button[data-view]');
  if (!target) return;
  const { action: task, view: pageView, id, page } = target.dataset;
  if (task === 'close-dialog') {
    dialog.close();
    return;
  }
  if (!engine) return;
  if (pageView) {
    navigate(pageView);
    return;
  }
  switch (task) {
    case 'guide': openGuide(); break;
    case 'import': openImport(id); break;
    case 'open-source': openSource(id, Number(page)); break;
    case 'original': original(id); break;
    case 'add': markDraft(id, Number(page), true, target); break;
    case 'remove': markDraft(id, Number(page), false, target); break;
    case 'clear-date': state.asOf = ''; render(); root.querySelector('[name="asOf"]')?.focus(); break;
    case 'demo-date': state.asOf = engine.case.snapshotDate; render(); root.querySelector('[name="asOf"]')?.focus(); break;
    case 'entity': state.entity = id; refreshFrom(target); break;
    case 'show-graph': state.entity = id; navigate('relations'); break;
    case 'report': state.reportId = id; render(true); break;
    case 'draft': state.reportId = ''; render(true); break;
    case 'export': exportReport(id); break;
  }
});

document.addEventListener('change', event => {
  const input = event.target;
  if (input.name === 'page' && dialog.contains(input)) {
    openSource(input.dataset.id, Number(input.value));
    return;
  }
  if (root.contains(input) && ['asOf', 'kind', 'entity'].includes(input.name)) {
    state[input.name] = input.value;
    render();
    root.querySelector('[name="' + input.name + '"]')?.focus({ preventScroll: true });
  }
});

document.addEventListener('input', event => {
  const input = event.target;
  if (input.form?.id !== 'dossier-form') return;
  if (input.name === 'title') {
    input.setCustomValidity('');
    state.draftTitle = input.value;
  }
  if (input.name === 'note') state.draftNote = input.value;
  persist();
});

document.addEventListener('submit', event => {
  const form = event.target;
  if (form.id === 'search-form') {
    event.preventDefault();
    state.query = form.elements.query.value.trim();
    render();
    root.querySelector('.search-input')?.focus({ preventScroll: true });
  } else if (form.id === 'import-form') {
    event.preventDefault();
    void submitImport(form);
  } else if (form.id === 'dossier-form') {
    event.preventDefault();
    saveReport(form);
  }
});

dialog.addEventListener('close', () => { dialogSource = null; });
window.addEventListener('hashchange', () => {
  if (location.hash !== '#view-root') render(true);
});

async function start() {
  try {
    const [sqlite, corpus, database] = await Promise.all([
      initSqlite(),
      fetch(new URL('../data/demo.json', import.meta.url)).then(response => {
        if (!response.ok) throw new Error('Не удалось загрузить демонстрационные материалы.');
        return response.json();
      }),
      openStorage().catch(() => null)
    ]);
    engine = new ResearchIndex(sqlite, corpus);
    storage = database;
    state.query = corpus.case.defaultQuery;
    state.entity = corpus.case.leadEntity;
    state.draftTitle = corpus.case.title;
    if (storage) {
      try {
        const [imports, saved] = await Promise.all([storage.all('imports'), storage.get('workspace', 'current')]);
        imports.sort((a, b) => a.source.version - b.source.version);
        for (const item of imports) {
          engine.addSource(item.source);
          importedFiles.set(item.source.id, item);
        }
        if (saved) Object.assign(state, saved);
      } catch {
        announce('Не удалось восстановить часть локальных данных.');
      }
    }
    render();
  } catch (error) {
    appStatus.textContent = 'Ошибка загрузки';
    root.innerHTML = '<div class="empty"><h1>Не удалось открыть «Ресерчер»</h1><p>' + esc(error.message) +
      '</p><p>Обновите страницу. При локальном запуске проверьте, что приложение открыто через сервер.</p></div>';
  }
}

void start();
