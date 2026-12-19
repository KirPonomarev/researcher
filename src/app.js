import initSqlite from '../vendor/sqlite/index.mjs';
import { ResearchIndex } from './engine.js';
import { openStorage } from './storage.js';
import { extractPages, inspectFile } from './import.js';
import { esc, sourceDialog, views } from './views.js';
import { renderEvidence } from './evidence-view.js';
import { reviewDialog, coverageDialog } from './local-dialogs.js';
import { api, asBase64, loadCorpus } from './local-client.js';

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
let localWorkspace = false;
let claimRows = [];
let searchAttempt = 0;
let historicalDate = '';
let historicalRows = [];
const importedFiles = new Map();
const state = {
  query: '', kind: '', asOf: '', entity: '', claimId: '', localHits: null, draft: [], draftTitle: '', draftNote: '', reports: [], reportId: ''
};

const view = () => {
  const name = location.hash.slice(1).split('/')[0];
  if (localWorkspace && (name === 'evidence' || !name)) return 'evidence';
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
  storage.put('workspace', localWorkspace ? 'wolves' : 'current', workspaceState()).catch(() => {
    announce('Браузер не смог сохранить изменения. Скачайте досье перед закрытием.');
  });
}

function updateStatus() {
  const navButton = document.querySelector('.navigation [data-view="dossier"]');
  if (navButton) navButton.setAttribute('aria-label', 'Досье, фрагментов ' + state.draft.length);
  const local = importedFiles.size;
  appStatus.textContent = localWorkspace ? 'Локальное исследование' : storage
    ? (local ? 'Локальных источников · ' + local : 'Демонстрационная база')
    : 'Временная сессия';
}

function render(focus = false) {
  if (!engine) return;
  const current = view();
  root.innerHTML = current === 'evidence' ? renderEvidence(engine, state) : views[current](engine, state);
  if (current === 'evidence' && state.asOf && state.asOf !== historicalDate) void loadHistorical(state.asOf);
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
  if (localWorkspace) {
    openDialog(`<h2 id="dialog-title">Как пользоваться</h2>
      <ol class="guide-list">
        <li>Откройте доказательства и выберите отдельное утверждение.</li>
        <li>Сопоставьте объяснение, ограничения и точные фрагменты источников.</li>
        <li>Найдите дополнительные материалы или импортируйте свой документ. Затем добавьте свидетельство в карточку и сохраните редакцию.</li>
        <li>Выпустите досье. В журнале сохранятся состояние корпуса, свидетельства и выполненные запросы.</li>
      </ol>
      <p>Документы и версии исследования хранятся на этом Mac. Ссылки «Публикация» ведут к внешним источникам.</p>`);
    return;
  }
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
    if (localWorkspace) {
      const job = await api('intake', {
        filename: file.name, original: asBase64(info.buffer),
        title: values.get('title'), publisher: values.get('publisher'), published: values.get('published'),
        previousId: form.dataset.previous
      });
      if (job.duplicate) {
        feedback.textContent = 'Этот файл уже в базе · ' + job.duplicate.title;
        return;
      }
      await processLocalImport(job, info, feedback);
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

async function processLocalImport(job, info, feedback) {
  try {
    const pages = await extractPages(info, ({ page, total, status, progress }) => {
      const percent = status === 'ocr-recognize' && Number.isFinite(progress) ? ' · ' + Math.round(progress * 100) + '%' : '';
      feedback.textContent = 'Распознаём страницу ' + page + ' из ' + total + percent;
    }, {
      completed: new Map(job.pages.map(page => [page.page, page])),
      onPage: async (page, value) => {
        await api('intake/' + job.id + '/page', { page, ...value });
        feedback.textContent = 'Сохранено страниц или фрагментов · ' + page;
      }
    });
    const { source } = await api('intake/' + job.id + '/complete', { total: pages.length });
    if (!engine.source(source.id)) engine.addSource(source);
    state.asOf = '';
    state.kind = '';
    state.localHits = null;
    render();
    if (dialog.open && dialogBody.contains(feedback)) openSource(source.id, 1);
    announce('Оригинал и индекс сохранены на диске.');
  } catch (error) {
    await api('intake/' + job.id + '/fail', { error: error.message.slice(0, 600) }).catch(() => {});
    throw error;
  }
}

async function resumeImport(id) {
  if (importBusy) return;
  importBusy = true;
  openDialog('<h2 id="dialog-title">Возобновление импорта</h2><p class="form-feedback" role="status">Открываем оригинал из архива…</p>');
  const feedback = dialogBody.querySelector('.form-feedback');
  try {
    const [job, response] = await Promise.all([api('intake/' + id), fetch('/api/original/' + id)]);
    if (!response.ok) throw new Error('Оригинал не найден в архиве.');
    const file = new File([await response.blob()], job.source.filename);
    await processLocalImport(job, await inspectFile(file), feedback);
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    importBusy = false;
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
  if (localWorkspace && source.digest) {
    void fetch('/api/original/' + source.digest).then(async response => {
      if (!response.ok) throw new Error('Оригинал не найден в архиве.');
      download(source.filename, await response.blob());
    }).catch(error => announce(error.message));
    return;
  }
  const lines = [
    source.title, localWorkspace ? (source.coverage ?? 'Редакционная выписка') : 'Вымышленный документ для демонстрации',
    source.publisher, source.url ?? '',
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

function historicalClaims(asOf) {
  return asOf === historicalDate ? historicalRows : [];
}

async function loadHistorical(asOf) {
  try {
    const rows = await api('claims?asOf=' + encodeURIComponent(asOf));
    if (state.asOf !== asOf) return;
    historicalDate = asOf;
    historicalRows = rows;
    if (view() === 'evidence') render();
  } catch (error) {
    announce(error.message);
  }
}

function openReview(id) {
  const claim = claimRows.find(item => item.id === id);
  if (!claim || state.asOf) return;
  const sources = engine.sources().map(source => engine.source(source.id));
  openDialog(reviewDialog(claim, sources, state.asOf));
}

function refKey(ref) {
  return ref.sourceId + '/' + ref.page;
}

async function saveReview(form) {
  const { id, revision } = form.dataset;
  const claim = claimRows.find(item => item.id === id);
  if (!claim) return;
  const values = new FormData(form);
  const kept = new Set(values.getAll('keep'));
  const keys = new Map(claim.evidence.filter(ref => kept.has(refKey(ref))).map(ref => [refKey(ref), ref]));
  const nextRef = values.get('addRef');
  if (nextRef) {
    const [sourceId, page] = nextRef.split('/');
    const knownGroup = claimRows.flatMap(row => row.evidence)
      .find(ref => ref.sourceId === sourceId)?.independenceGroup;
    const independenceGroup = values.get('independenceGroup').trim() || knownGroup || sourceId;
    keys.set(nextRef, { sourceId, page: Number(page),
      stance: values.get('stance'), note: values.get('note'), independenceGroup });
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const updated = await api('claims/' + id + '/review', {
      expectedRevision: Number(revision), verdict: values.get('verdict'), reasoning: values.get('reasoning'),
      evidence: [...keys.values()]
    });
    claimRows = claimRows.map(row => row.id === id ? updated : row);
    historicalDate = '';
    historicalRows = [];
    if (dialog.open && dialogBody.contains(form)) dialog.close();
    render();
    root.querySelector('#claim-detail')?.focus({ preventScroll: true });
    announce('Редакция утверждения сохранена.');
  } catch (error) {
    const feedback = form.querySelector('.form-feedback');
    if (feedback) feedback.textContent = error.message;
    else announce(error.message);
  } finally {
    button.disabled = false;
  }
}

async function runLocalSearch() {
  const attempt = ++searchAttempt;
  state.localHits = null;
  try {
    const { matches } = await api('search', { query: state.query, asOf: state.asOf, kind: state.kind });
    if (attempt !== searchAttempt) return;
    state.localHits = matches;
    if (view() === 'search') {
      const wasSearch = document.activeElement?.classList.contains('search-input');
      render();
      if (wasSearch) root.querySelector('.search-input')?.focus({ preventScroll: true });
    }
  } catch (error) {
    announce(error.message);
  }
}

async function showCoverage() {
  try {
    openDialog(coverageDialog(await api('coverage')));
  } catch (error) {
    announce(error.message);
  }
}

async function downloadStudy(id) {
  try {
    const result = id ? await api('reports/' + id) : await api('reports', { asOf: state.asOf });
    download('researcher-study-' + result.created.slice(0, 10) + '-' + result.id.slice(0, 8) + '.md',
      new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }));
    if (!id) announce('Версия досье сохранена с контрольной суммой.');
  } catch (error) {
    announce(error.message);
  }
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
    case 'claim':
      state.claimId = id;
      refreshFrom(target);
      if (window.matchMedia('(max-width: 760px)').matches) root.querySelector('#claim-detail')?.focus();
      break;
    case 'review-claim': openReview(id); break;
    case 'show-coverage': void showCoverage(); break;
    case 'export-study': void downloadStudy(); break;
    case 'download-study': void downloadStudy(id); break;
    case 'resume-import': void resumeImport(id); break;
    case 'import': openImport(id); break;
    case 'open-source': openSource(id, Number(page)); break;
    case 'original': original(id); break;
    case 'add': markDraft(id, Number(page), true, target); break;
    case 'remove': markDraft(id, Number(page), false, target); break;
    case 'clear-date': state.asOf = ''; state.localHits = null; searchAttempt++; render(); root.querySelector('[name="asOf"]')?.focus(); break;
    case 'demo-date': state.asOf = engine.case.snapshotDate; state.localHits = null; searchAttempt++; render(); root.querySelector('[name="asOf"]')?.focus(); break;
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
    state.localHits = null;
    searchAttempt++;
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
    state.localHits = null;
    render();
    if (localWorkspace) void runLocalSearch();
    root.querySelector('.search-input')?.focus({ preventScroll: true });
  } else if (form.id === 'import-form') {
    event.preventDefault();
    void submitImport(form);
  } else if (form.id === 'dossier-form') {
    event.preventDefault();
    saveReport(form);
  } else if (form.id === 'review-form') {
    event.preventDefault();
    void saveReview(form);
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
      loadCorpus(),
      openStorage().catch(() => null)
    ]);
    localWorkspace = Boolean(corpus.localWorkspace);
    engine = new ResearchIndex(sqlite, corpus);
    storage = database;
    if (localWorkspace) {
      claimRows = corpus.claimRows;
      engine.study = corpus.study;
      engine.claims = ({ asOf } = {}) => asOf ? historicalClaims(asOf) : claimRows;
      document.querySelector('[data-view="evidence"]').hidden = false;
      document.querySelector('.brand').href = '#evidence';
      document.querySelector('.brand').setAttribute('aria-label', 'Ресерчер, доказательства');
      document.querySelector('.workspace-label').textContent = 'Исследовательское дело';
      document.querySelector('.workspace-name').textContent = corpus.case.title;
    }
    state.query = corpus.case.defaultQuery;
    state.entity = corpus.case.leadEntity;
    state.draftTitle = corpus.case.title;
    if (storage) {
      try {
        const [imports, saved] = await Promise.all([
          localWorkspace ? [] : storage.all('imports'),
          storage.get('workspace', localWorkspace ? 'wolves' : 'current')
        ]);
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
