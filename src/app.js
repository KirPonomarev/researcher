import { StudyIndex } from './study.js';
import { caseScope, importKey, scopedImports } from './inquiry/cases.js';
import initSqlite from '../vendor/sqlite/index.mjs';
import { ResearchIndex } from './engine.js';
import { openStorage } from './storage.js';
import { extractPages, inspectFile } from './import.js';
import { esc, sourceDialog, views } from './views.js';
import { renderEvidence } from './evidence-view.js';
import { laboratoryUI } from './lab-client.js';
import { reviewDialog, coverageDialog, verificationDialog } from './local-dialogs.js';
import { api, apiURL, asBase64, loadCorpus } from './local-client.js';
import { claimForm, journalForm, lineageForm, portPreviewDialog, renderIntegrations, renderJournal, restoreForm, welcomeView, workspaceForm } from './workspace-view.js';

import { preference } from './workbench.js';
import { mountShell, records } from './navigation.js';
import { questionUI } from './ask.js';
import { bindCollections, collection, selectRecord, setMarks } from './collection.js';

const root = document.querySelector('#view-root');
const dialog = document.querySelector('#dialog');
const dialogBody = document.querySelector('#dialog-body');
const appStatus = document.querySelector('#app-status');
const toast = document.querySelector('#toast');
const workspacePicker = document.querySelector('#workspace-picker');

let engine;
let laboratory;
let storage;
let toastTimer;
let dialogSource;
let importBusy = false;
let localWorkspace = false;
let workspaceId = '';
let claimRows = [];
let searchAttempt = 0;
let historicalDate = '';
let historicalRows = [];
const overview = { data: null, error: '', loading: false };
const importedFiles = new Map();
const state = {
  bookmarks: [], query: '', kind: '', asOf: '', entity: '', claimId: '', localHits: null, draft: [], draftTitle: '', draftNote: '', reports: [], reportId: ''
};

const view = () => {
  const name = location.hash.slice(1).split('/')[0];
  if (name === 'saved') return name;
  if (!name || name === 'ask') return 'ask';
  if (localWorkspace && ['lab', 'monitor', 'evidence', 'journal', 'integrations'].includes(name)) return name;
  return Object.hasOwn(views, name) ? name : 'search';
};
const today = () => new Date().toISOString().slice(0, 10);
let scope;
const workspaceParam = () => new URL(location.href).searchParams.get('workspace');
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
  storage.put('workspace', scope, workspaceState()).catch(() => {
    announce('Браузер не смог сохранить изменения. Скачайте досье перед закрытием.');
  });
}

const shell = mountShell({ dialog, openDialog, navigate, choose, goToWorkspace, engine:() => engine });
const restoreList = bindCollections(root, { render, choose, toggleMark });
const questions = questionUI({
  root, render, openDialog, download, announce, invalidateOverview,
  openRun:run => laboratory.showRun(run),
  discover:query => { laboratory.discovery(query); navigate('monitor'); }
});

// Keep only stable keys in synchronous browser preferences. Toggling a bookmark
// must survive immediate navigation and must never overwrite another tab's draft.
const marksKey = () => 'marks.' + scope;
function readMarks() {
  try {
    const saved = JSON.parse(preference(marksKey()) || '[]');
    return Array.isArray(saved) ? saved.filter(k => typeof k === 'string') : [];
  } catch { return []; }
}

function toggleMark(key) {
  const remove = state.bookmarks.includes(key);
  state.bookmarks = remove ? state.bookmarks.filter(k => k !== key) : [key,...state.bookmarks];
  const saved = preference(marksKey(), JSON.stringify(state.bookmarks));
  render();
  announce((remove ? 'Закладка снята' : 'Добавлено в закладки') + (saved ? '' : ' · до закрытия страницы'));
}

window.addEventListener('storage', event => {
  if (!engine || (event.key && event.key !== 'researcher.ui.' + marksKey())) return;
  state.bookmarks = readMarks();
  if (root.querySelector('[data-list]')) render();
  else updateStatus();
});

function choose(key,id) {
  if (key === 'fragment') {
    openSource(id.id, id.page);
    return;
  }
  if (key === 'jump') {
    const split = id.indexOf(':');
    key = {claim:'evidence',source:'sources',entity:'entities'}[id.slice(0,split)];
    id = id.slice(split+1);
    if (!key) return;
    if (key === 'evidence' && !localWorkspace) {
      const row = engine.claims?.().find(c => c.id === id);
      if (row) { questions.select(row.question); navigate('ask'); }
      return;
    }
    state.asOf = state.kind = '';
    state.localHits = null;
    searchAttempt++;
    selectRecord(key,id,true);
  }
  if (key === 'entities') state.entity = id;
  if (key === 'evidence') state.claimId = id;
  if (key !== view()) { navigate(key); return; }
  render();
  if (matchMedia('(max-width:760px)').matches) root.querySelector('.sheet')?.focus({preventScroll:true});
  else root.querySelector('.result-go[aria-pressed=true]')?.focus({preventScroll:true});
}

function savedView() {
  const index = new Map(records(engine).map(item => [item.id,item]));
  const rows = state.bookmarks.map(mark => index.has(mark) ? { ...index.get(mark), mark } : null).filter(Boolean);
  return collection({key:'saved', title:'Закладки', rows,
    render:row => `<div class="company-line">${row.meta}</div><h1>${esc(row.title)}</h1>
      <p class="lead">${esc(row.subtitle)}</p>
      <div class="toolbar"><button class="button button-primary" data-action="jump" data-id="${esc(row.id)}">Открыть в разделе</button></div>`,
    empty:'<div class="empty"><h2>Пока нет закладок</h2><p>Нажмите значок закладки в списке тезисов, источников или сущностей.</p></div>' });
}

function updateStatus() {
  shell.paint(view(), { lab:claimRows.length, dossier:state.draft.length, saved:state.bookmarks.length,
    sources:engine.sources().length, entities:engine.entities().length, relations:engine.relations().length });
  appStatus.textContent = localWorkspace ? 'Локальная база' : storage
    ? (importedFiles.size ? 'Локальных источников · ' + importedFiles.size : 'Демонстрационная база')
    : 'Временная сессия';
}

// A copied link identifies a stable record, never a search query or an unsaved draft.
const addressable = new Set(['lab','evidence','sources','entities']);
function readRoute() {
  const section = view();
  if (!addressable.has(section) || !location.hash.includes('/')) return;
  let id;
  try { id = decodeURIComponent(location.hash.slice(location.hash.indexOf('/') + 1)); }
  catch { return; }
  if (!id) return;
  if (section === 'lab') laboratory.select(id);
  if (section === 'evidence') state.claimId = id;
  if (section === 'entities') state.entity = id;
  if (section === 'sources') state.kind = '';
  state.asOf = '';
  state.localHits = null;
  searchAttempt++;
  selectRecord(section,id,true);
}

function reflectRoute(section) {
  if (!addressable.has(section)) return;
  const list = root.querySelector('[data-list]');
  const id = list?.dataset.list === section && list.dataset.detail === 'true'
    ? list.querySelector('[data-record][aria-pressed=true]')?.dataset.record : '';
  if (!id && !location.hash.includes('/')) return;
  const hash = '#' + section + (id ? '/' + encodeURIComponent(id) : '');
  if (hash !== location.hash) history.replaceState(null,'',hash);
}

function render(focus = false) {
  if (!engine) return;
  const current = view();
  setMarks(state.bookmarks);
  const oldList = root.querySelector('[data-list]')?.dataset.list;
  const oldRecord = root.querySelector('[data-record][aria-pressed=true]')?.dataset.record;
  const oldScroll = root.querySelector('.paper')?.scrollTop;
  if (current === 'ask') root.innerHTML = questions.show(engine);
  else if (current === 'saved') root.innerHTML = savedView();
  else if (current === 'evidence') root.innerHTML = renderEvidence(engine, state);
  else if (['lab','monitor'].includes(current)) root.innerHTML = laboratory.show();
  else if (current === 'journal') root.innerHTML = renderJournal(engine, state, overview);
  else if (current === 'integrations') root.innerHTML = renderIntegrations(overview);
  else root.innerHTML = views[current](engine, state);
  if (['journal', 'integrations'].includes(current) && !overview.data && !overview.loading && !overview.error) {
    void loadOverview();
  }
  if (current === 'evidence' && state.asOf && state.asOf !== historicalDate) void loadHistorical(state.asOf);
  updateStatus();
  restoreList();
  reflectRoute(current);
  if (!focus && oldScroll && oldList === root.querySelector('[data-list]')?.dataset.list
    && oldRecord === root.querySelector('[data-record][aria-pressed=true]')?.dataset.record) {
    root.querySelector('.paper').scrollTop = oldScroll;
  }
  if (focus) {
    root.focus({ preventScroll:true });
    root.scrollTop = 0;
  }
  if (current === 'ask') questions.ready(focus);
}

function navigate(current) {
  if (dialog.open) dialog.close();
  if (location.hash === '#' + current) render(true);
  else location.hash = current;
}

function goToWorkspace(id) {
  if (!id || id === workspaceId) return;
  if (importBusy) {
    workspacePicker.value = workspaceId;
    announce('Дождитесь сохранения текущего импорта.');
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set('workspace', id);
  url.hash = 'ask';
  location.assign(url);
}

async function loadWorkspaces() {
  const current = { id: workspaceId, title: engine.study?.title || engine.case.title };
  const fill = items => {
    const values = items.some(item => item.id === workspaceId) ? items : [current, ...items];
    workspacePicker.replaceChildren(...values.map(item => new Option(item.title, item.id)));
    workspacePicker.value = workspaceId;
    workspacePicker.disabled = values.length < 2;
  };
  fill([current]);
  try {
    fill(await api('workspaces'));
  } catch (error) {
    announce('Не удалось загрузить список дел. ' + error.message);
  }
}

function invalidateOverview() {
  laboratory?.invalidate();
  overview.data = null;
  overview.error = '';
}

async function loadOverview() {
  if (overview.loading) return;
  overview.loading = true;
  try {
    overview.data = await api('coverage');
    overview.error = '';
  } catch (error) {
    overview.error = error.message || 'Журнал временно недоступен.';
  } finally {
    overview.loading = false;
    if (['journal', 'integrations'].includes(view())) render();
  }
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
        <li>В разделе «Задать вопрос» напишите, что хотите проверить. Ответ собирается из материалов открытого дела. Для готового тезиса можно сразу запросить возражения или раскрыть отчёт.</li>
        <li>Нажмите ⌘K или Ctrl+K, чтобы найти фрагмент, тезис или раздел. Значок закладки в списке сохраняет запись в этом браузере для текущего дела.</li>
        <li>В лаборатории задайте альтернативу и проверяемый исход. Нажмите «Проверить гипотезу» и изучите разбор.</li>
        <li>На вкладке «Устойчивость» временно исключите работу. В мониторинге можно найти публикации и отобрать карточки.</li>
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
      await processLocalImport(job, info, feedback, false);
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
    if (storage) await storage.put('imports', importKey(scope, source.id), { source, file, scope });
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

function showIndexedSource(source, feedback) {
  if (!engine.source(source.id)) engine.addSource(source);
  state.asOf = '';
  state.kind = '';
  state.localHits = null;
  searchAttempt++;
  invalidateOverview();
  render();
  if (dialog.open && dialogBody.contains(feedback)) openSource(source.id, 1);
  announce('Оригинал и индекс сохранены на диске.');
}

async function processLocalImport(job, info, feedback, takeover) {
  const { token, pages: savedPages, indexed, source: existingSource } = await api('intake/' + job.id + '/begin', { takeover });
  if (indexed) {
    showIndexedSource(existingSource, feedback);
    return;
  }
  try {
    const pages = await extractPages(info, ({ page, total, status, progress }) => {
      const percent = status === 'ocr-recognize' && Number.isFinite(progress) ? ' · ' + Math.round(progress * 100) + '%' : '';
      feedback.textContent = 'Распознаём страницу ' + page + ' из ' + total + percent;
    }, {
      completed: new Map(savedPages.map(page => [page.page, page])),
      onPage: async (page, value) => {
        await api('intake/' + job.id + '/page', { page, ...value, token });
        feedback.textContent = 'Сохранено страниц или фрагментов · ' + page;
      }
    });
    const { source } = await api('intake/' + job.id + '/complete', { total: pages.length, token });
    showIndexedSource(source, feedback);
  } catch (error) {
    await api('intake/' + job.id + '/fail', { error: error.message.slice(0, 600), token }).catch(() => {});
    invalidateOverview();
    throw error;
  }
}

async function resumeImport(id) {
  if (importBusy) return;
  importBusy = true;
  openDialog('<h2 id="dialog-title">Возобновление импорта</h2><p class="form-feedback" role="status">Открываем оригинал из архива…</p>');
  const feedback = dialogBody.querySelector('.form-feedback');
  try {
    const [job, response] = await Promise.all([api('intake/' + id), fetch(apiURL('original/' + id))]);
    if (!response.ok) throw new Error('Оригинал не найден в архиве.');
    const file = new File([await response.blob()], job.source.filename);
    await processLocalImport(job, await inspectFile(file), feedback, true);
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
    void fetch(apiURL('original/' + source.digest)).then(async response => {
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
    announce(localWorkspace ? 'Фрагмент добавлен в черновик.' : 'Фрагмент добавлен в досье.');
  } else if (!add) {
    state.draft = state.draft.filter(ref => !(ref.sourceId === id && ref.page === page));
    announce(localWorkspace ? 'Фрагмент убран из черновика.' : 'Фрагмент убран из досье.');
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
    keys.set(nextRef, { sourceId, page: Number(page),
      stance: values.get('stance'), note: values.get('note') });
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const updated = await api('claims/' + id + '/review', {
      expectedRevision: Number(revision), verdict: values.get('verdict'), reasoning: values.get('reasoning'),
      actor: values.get('actor')?.trim() || undefined, evidence: [...keys.values()]
    });
    claimRows = claimRows.map(row => row.id === id ? updated : row);
    historicalDate = '';
    historicalRows = [];
    invalidateOverview();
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
  if (!localWorkspace || view() !== 'search' || !state.query.trim()) return;
  const attempt = ++searchAttempt;
  state.localHits = null;
  try {
    const { matches } = await api('search', { query: state.query, asOf: state.asOf, kind: state.kind });
    invalidateOverview();
    if (attempt !== searchAttempt) return;
    state.localHits = matches;
    if (view() === 'search') {
      const activeName = root.contains(document.activeElement) ? document.activeElement.name : '';
      render();
      if (activeName && ['query', 'kind', 'asOf'].includes(activeName)) {
        root.querySelector('[name="' + activeName + '"]')?.focus({ preventScroll: true });
      }
    }
  } catch (error) {
    announce(error.message);
  }
}

async function showCoverage() {
  try {
    const data = await api('coverage');
    overview.data = data;
    overview.error = '';
    openDialog(coverageDialog(data));
  } catch (error) {
    announce(error.message);
  }
}

async function downloadStudy(id) {
  try {
    const result = id ? await api('reports/' + id) : await api('reports', { asOf: state.asOf });
    download('researcher-study-' + result.created.slice(0, 10) + '-' + result.id.slice(0, 8) + '.md',
      new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }));
    if (!id) {
      invalidateOverview();
      announce('Версия досье сохранена с контрольной суммой.');
    }
  } catch (error) {
    announce(error.message);
  }
}

function nonemptyLines(value) {
  return String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

async function submitWorkspaceAction(form) {
  const feedback = form.querySelector('.form-feedback');
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  feedback.textContent = '';
  const data = new FormData(form);
  const get = name => data.get(name)?.trim?.() || '';
  try {
    switch (form.id) {
      case 'workspace-form': {
        const workspace = await api('workspaces', {
          title: get('title'), question: get('question'), scope: get('scope'),
          protocol: nonemptyLines(get('protocol')), limitations: nonemptyLines(get('limitations'))
        });
        goToWorkspace(workspace.id);
        return;
      }
      case 'claim-form': {
        const path = form.dataset.parent ? 'claims/' + form.dataset.parent + '/derive' : 'claims';
        const claim = await api(path, {
          question: get('question'), statement: get('statement'), category: get('category') || undefined,
          horizon: get('horizon') || undefined, reasoning: get('reasoning') || undefined
        });
        claimRows = [...claimRows, claim];
        state.claimId = claim.id;
        laboratory?.select(claim.id);
        selectRecord('lab',claim.id,true);
        selectRecord('evidence',claim.id,true);
        historicalDate = '';
        historicalRows = [];
        state.asOf = '';
        invalidateOverview();
        dialog.close();
        render();
        root.querySelector('#claim-detail')?.focus({ preventScroll: true });
        announce('Утверждение создано.');
        return;
      }
      case 'journal-form': {
        const [sourceId, page] = get('sourceRef').split('/');
        await api('actions', {
          kind: get('kind'), note: get('note'), sourceId: sourceId || undefined,
          page: page ? Number(page) : undefined,
          claimId: get('claimId') || undefined
        });
        dialog.close();
        invalidateOverview();
        render();
        announce('Запись добавлена в журнал.');
        return;
      }
      case 'lineage-form': {
        const sourceId = get('sourceId');
        const targetId = get('targetId');
        if (sourceId === targetId) throw new Error('Выберите два разных источника.');
        await api('lineage', { sourceId, targetId, relation: get('relation'), note: get('note') });
        const current = await api('claims');
        if (Array.isArray(current)) claimRows = current;
        historicalDate = '';
        historicalRows = [];
        dialog.close();
        invalidateOverview();
        render();
        announce('Связь источников сохранена.');
        return;
      }
      case 'restore-form': {
        const archive = data.get('archive');
        if (!archive?.size) throw new Error('Выберите файл резервной копии.');
        let backup;
        try {
          backup = JSON.parse(await archive.text());
        } catch {
          throw new Error('Файл не удалось прочитать как резервную копию JSON.');
        }
        feedback.textContent = 'Проверяем содержимое копии…';
        const workspace = await api('restore', { backup });
        goToWorkspace(workspace.id);
        return;
      }
    }
  } catch (error) {
    feedback.textContent = error.message || 'Не удалось сохранить изменения.';
  } finally {
    button.disabled = false;
  }
}

async function downloadBackup(button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const archive = await api('backup');
    const file = 'researcher-' + workspaceId + '-' + today() + '.json';
    download(file, new Blob([JSON.stringify(archive)], { type: 'application/json;charset=utf-8' }));
    announce('Резервная копия скачана.');
  } catch (error) {
    announce(error.message);
  } finally {
    button.disabled = false;
  }
}

async function previewPort(id, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const result = await api('ports/' + id + '/preview', { question: engine.study.question, maxItems: 3 });
    openDialog(portPreviewDialog(result));
  } catch (error) {
    announce(error.message);
  } finally {
    button.disabled = false;
  }
}

async function verifyWorkspace(button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    openDialog(verificationDialog(await api('verify')));
  } catch (error) {
    announce(error.message);
  } finally {
    button.disabled = false;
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
  if (!engine && !(localWorkspace && ['create-workspace', 'restore-workspace', 'select-workspace'].includes(task))) return;
  if (pageView) {
    navigate(pageView);
    return;
  }
  switch (task) {
    case 'jump': choose('jump',id); break;
    case 'guide': openGuide(); break;
    case 'create-workspace': if (localWorkspace && !importBusy) openDialog(workspaceForm()); break;
    case 'select-workspace': if (localWorkspace) goToWorkspace(id); break;
    case 'create-claim': if (localWorkspace && (!state.asOf || ['lab','ask'].includes(view()))) openDialog(claimForm()); break;
    case 'log-action': if (localWorkspace) openDialog(journalForm(engine.sources().map(source => engine.source(source.id)), claimRows, '')); break;
    case 'link-source': if (localWorkspace) openDialog(lineageForm(engine.sources())); break;
    case 'backup-workspace': if (localWorkspace) void downloadBackup(target); break;
    case 'restore-workspace': if (localWorkspace && !importBusy) openDialog(restoreForm()); break;
    case 'preview-port': if (localWorkspace) void previewPort(id, target); break;
    case 'refresh-overview': invalidateOverview(); void loadOverview(); break;
    case 'open-plan': laboratory.select(id); selectRecord('lab',id,true); navigate('lab'); break;
    case 'review-claim': openReview(id); break;
    case 'show-coverage': void showCoverage(); break;
    case 'verify-workspace': if (localWorkspace) void verifyWorkspace(target); break;
    case 'export-study': void downloadStudy(); break;
    case 'download-study': void downloadStudy(id); break;
    case 'resume-import': void resumeImport(id); break;
    case 'import': openImport(id); break;
    case 'open-source': openSource(id, Number(page)); break;
    case 'original': original(id); break;
    case 'add': markDraft(id, Number(page), true, target); break;
    case 'remove': markDraft(id, Number(page), false, target); break;
    case 'clear-date':
    case 'demo-date':
      state.asOf = task === 'clear-date' ? '' : engine.case.snapshotDate;
      state.localHits = null;
      searchAttempt++;
      render();
      root.querySelector('[name="asOf"]')?.focus();
      void runLocalSearch();
      break;
    case 'entity': state.entity = id; refreshFrom(target); break;
    case 'show-graph': state.entity = id; navigate('relations'); break;
    case 'report': state.reportId = id; render(true); break;
    case 'draft': state.reportId = ''; render(true); break;
    case 'export': exportReport(id); break;
  }
});

document.addEventListener('change', event => {
  const input = event.target;
  if (input === workspacePicker && localWorkspace) {
    goToWorkspace(input.value);
    return;
  }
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
    if (input.name !== 'entity') void runLocalSearch();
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
    void runLocalSearch();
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
  } else if (['workspace-form', 'claim-form', 'journal-form', 'lineage-form', 'restore-form'].includes(form.id)) {
    event.preventDefault();
    void submitWorkspaceAction(form);
  }
});

dialog.addEventListener('close', () => { if (!dialog.open) dialogSource = null; });
window.addEventListener('hashchange', () => {
  if (laboratory && ['lab','monitor'].includes(view())) laboratory.invalidate();
  if (engine && location.hash !== '#view-root') { readRoute(); render(true); }
});

async function start() {
  try {
    const [sqlite, corpus, database] = await Promise.all([
      initSqlite(),
      loadCorpus(),
      openStorage().catch(() => null)
    ]);
    localWorkspace = Boolean(corpus.localWorkspace);
    if (corpus.welcome) {
      document.querySelector('#case-name').textContent = 'Мои дела';
      document.querySelector('.app-shell').classList.add('is-welcome');
      document.querySelector('.brand').href = './';
      document.querySelector('.brand').setAttribute('aria-label', 'Ресерчер');
      appStatus.textContent = 'Локальное хранилище';
      root.innerHTML = welcomeView(corpus.workspaces || []);
      return;
    }
    engine = new ResearchIndex(sqlite, corpus);
    engine.localWorkspace = localWorkspace;
    engine.demoCase = corpus.demoCase;
    storage = database;
    if (localWorkspace) {
      claimRows = corpus.claimRows ?? [];
      workspaceId = corpus.workspace?.id || workspaceParam() || corpus.study.id;
      state.localResearch = true;
      engine.study = corpus.study;
      engine.claims = ({ asOf } = {}) => asOf ? historicalClaims(asOf) : claimRows;
      laboratory = laboratoryUI({ root, dialog, engine: () => engine, render, view, navigate, openDialog,
        announce, download,
        selectClaim(id) { state.claimId = id; state.asOf = ''; selectRecord('evidence',id,true); },
        updateClaim(claim) {
          claimRows = claimRows.map(row => row.id === claim.id ? claim : row);
          state.claimId = claim.id;
          historicalDate = '';
          historicalRows = [];
          invalidateOverview();
        }
      });
      if (!workspaceParam()) {
        const url = new URL(location.href);
        url.searchParams.set('workspace', workspaceId);
        window.history.replaceState(null, '', url);
      }
      void loadWorkspaces();
    } else if (corpus.study) {
      // Scientific demo: the same schema and editorial decisions, entirely
      // in the browser. No local server capabilities are advertised.
      const study = new StudyIndex(engine, corpus.study, corpus.claims, {
        sources:corpus.sources, links:corpus.sourceRelations
      });
      claimRows = study.claims();
      engine.study = corpus.study;
      engine.claims = () => claimRows;
    }
    scope = caseScope(corpus, workspaceId);
    await questions.connect(storage, scope, engine);
    shell.mount(localWorkspace);
    state.query = corpus.case.defaultQuery;
    state.entity = corpus.case.leadEntity;
    state.draftTitle = corpus.case.title;
    if (storage) {
      try {
        const [imports, saved] = await Promise.all([
          localWorkspace ? [] : storage.all('imports'),
          storage.get('workspace', scope).then(record =>
            record ?? (workspaceId === 'wolf-moose-evidence' ? storage.get('workspace', 'wolves') : undefined))
        ]);
        for (const item of scopedImports(imports, scope)) {
          engine.addSource(item.source);
          importedFiles.set(item.source.id, item);
        }
        if (saved) Object.assign(state, saved);
      } catch {
        announce('Не удалось восстановить часть локальных данных.');
      }
    }
    state.bookmarks = readMarks();
    readRoute();
    render();
  } catch (error) {
    appStatus.textContent = 'Ошибка загрузки';
    root.innerHTML = '<div class="empty"><h1>Не удалось открыть «Ресерчер»</h1><p>' + esc(error.message) +
      '</p><p>Обновите страницу. При локальном запуске проверьте, что приложение открыто через сервер.</p></div>';
  }
}

void start();
