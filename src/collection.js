import { icon } from './workbench.js';
import { esc } from './html.js';

// Only presentation state. The record and its revision always come from the current corpus.
const lists = new Map();
const pageSize = 60;
let marks = new Set();

export function setMarks(keys) { marks = new Set(keys); }
export function normalize(value) { return String(value).toLocaleLowerCase('ru').replaceAll('ё','е').trim(); }

function listFor(key) {
  if (!lists.has(key)) lists.set(key, {
    query:'', filters:false, saved:false, expanded:false, detail:false, limit:pageSize, id:'', scroll:0
  });
  return lists.get(key);
}

export function selectRecord(key, id, reset = false) {
  const list = listFor(key);
  if (reset) Object.assign(list, { query:'', saved:false, filters:false, scroll:0 });
  Object.assign(list, { id, detail:true, expanded:false, reveal:true });
}

export function matchingRows(rows, query, saved, bookmarks) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (saved && !bookmarks.has(row.mark)) return false;
    if (!words.length) return true;
    const haystack = normalize([row.title,row.subtitle,row.meta,row.leftover,row.keywords].join(' '));
    return words.every(word => haystack.includes(word));
  });
}

function bookmark(mark) {
  if (!mark) return '';
  const label = marks.has(mark) ? 'Убрать из закладок' : 'В закладки';
  return `<button type="button" class="icon-btn mark" data-mark="${esc(mark)}" aria-pressed="${marks.has(mark)}"
    title="${label}" aria-label="${label}">${icon('bookmark')}</button>`;
}

function result(row, current, key) {
  const branch = key === 'lab' || key === 'review';
  return `<div class="result-line" data-current="${current}">
    <button class="result-go ${branch ? 'lab-branch' : ''}" type="button" data-record="${esc(row.id)}"
      ${branch ? 'data-lab="branch"' : ''} data-id="${esc(row.id)}" aria-pressed="${current}">
      <span class="row-body"><span class="row-name">${esc(row.title)}</span>
      ${row.subtitle ? `<span class="row-sub">${esc(row.subtitle)}</span>` : ''}</span>
      <span class="row-meta"><span>${esc(row.meta)}</span><span>${esc(row.leftover)}</span></span>
    </button>${bookmark(row.mark)}
  </div>`;
}

export function collection({ key, title, rows, selected, render, filters='', search='', empty='', tabs='', tools='', filtered=false }) {
  const s = listFor(key);
  const items = matchingRows(rows, s.query, s.saved, marks);
  const position = Math.max(0, items.findIndex(row => row.id === (selected || s.id)));
  const active = items[position];
  const limit = Math.max(s.limit,position+1);
  const toggle = s.expanded ? 'Показать карточку' : 'Развернуть список';
  const reset = s.query || s.saved;
  const noRows = reset ? '<div class="empty">Ничего не найдено. Измените запрос или сбросьте фильтры.</div>' :
    empty || '<div class="empty">Нет записей</div>';
  return `<div class="collection" data-list="${key}" data-full="${s.expanded}" data-detail="${s.detail && !!active}">
    <section class="tray" aria-label="${esc(title)}">
      <div class="finder">
        <div class="top-list"><h1>${esc(title)}</h1>${tools}
          <button type="button" data-list-action="expand" class="icon-btn expand" title="${toggle}" aria-label="${toggle}">${icon(s.expanded?'panel':'list')}</button>
        </div>
        ${tabs}
        <div class="search-line">
          ${search || `<label>${icon('search')}<input type="search" data-in-list aria-label="Поиск в списке" placeholder="Поиск в списке" value="${esc(s.query)}"></label>`}
          <button type="button" ${key==='saved'?'hidden':''} data-list-action="filters" class="icon-btn filters-button" aria-label="Все фильтры" aria-expanded="${s.filters}" data-active="${s.saved || filtered}" title="Все фильтры">${icon('filter')}</button>
        </div>
        <div class="list-filters" ${s.filters?'':'hidden'}>${filters}
          <label><input type="checkbox" data-saved-only ${s.saved?'checked':''}> Только закладки</label>
        </div>
        <div class="match-line"><span role="status">${reset || filtered ? 'Найдено' : 'Всего'} ${items.length}${key==='search' && items.length===80 ? '+' : ''}</span>
          ${reset ? '<button data-list-action="reset">Сбросить</button>' : ''}</div>
      </div>
      <div class="record-list">${active ? items.slice(0,limit).map(row => result(row,active === row,key)).join('') : noRows}
        ${items.length>limit ? `<button class="button button-quiet" data-list-action="more">Показать ещё · ${items.length-limit}</button>` : ''}
      </div>
    </section>
    <div class="paper" ${active || reset || filtered ? '' : 'hidden'}>
      <div class="card-bar"><button type="button" data-list-action="back">${icon('arrow')} К списку</button>
        <span>${position+1} из ${items.length}</span>${bookmark(active?.mark)}</div>
      <article class="sheet" tabindex="-1">${active ? render(active) : '<p class="placeholder">Нет записей для просмотра</p>'}</article>
    </div>
  </div>`;
}

export function bindCollections(root, { render, choose, toggleMark }) {
  const current = () => root.querySelector('[data-list]');
  function update(target, reset = false) {
    const s = listFor(current().dataset.list);
    const selector = target.hasAttribute('data-in-list') ? '[data-in-list]'
      : target.hasAttribute('data-saved-only') ? '[data-saved-only]' : `[data-list-action="${target.dataset.listAction}"]`;
    const caret = target.selectionStart;
    if (reset) { s.scroll = 0; s.limit = pageSize; }
    render();
    const next = root.querySelector(selector);
    (next || root.querySelector('[data-in-list],.result-go'))?.focus({preventScroll:true});
    if (caret != null && next) next.setSelectionRange(caret,caret);
  }
  root.addEventListener('input', ({target,isComposing}) => {
    if (!target.matches('[data-in-list]') || isComposing) return;
    listFor(current().dataset.list).query = target.value;
    update(target,true);
  });
  root.addEventListener('change', ({target}) => {
    if (!target.matches('[data-saved-only]')) return;
    listFor(current().dataset.list).saved = target.checked;
    update(target,true);
  });
  root.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target || !current()) return;
    const key = current().dataset.list;
    const s = listFor(key);
    const { mark, record, listAction } = target.dataset;
    if (mark) {
      toggleMark(mark);
      [...root.querySelectorAll('[data-mark]')].find(b => b.dataset.mark === mark && b.offsetWidth)?.focus({preventScroll:true});
    } else if (record) {
      selectRecord(key,record);
      if (!target.dataset.lab) choose(key,record);
    } else if (listAction) {
      switch (listAction) {
        case 'expand': s.expanded = !s.expanded; break;
        case 'back': s.detail = false; break;
        case 'filters': s.filters = !s.filters; break;
        case 'more': s.limit = root.querySelectorAll('.result-go').length + pageSize; break;
        case 'reset': s.query = ''; s.saved = false; break;
      }
      update(target,listAction==='reset');
      if (listAction==='back') root.querySelector('.result-go[aria-pressed=true]')?.focus();
    }
  });
  root.addEventListener('scroll', ({target}) => {
    if (target.matches('.record-list') && current()) listFor(current().dataset.list).scroll = target.scrollTop;
  },true);
  root.addEventListener('keydown', event => {
    if (event.target.matches('[data-in-list]') && event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      root.querySelector('.result-go')?.click();
      return;
    }
    if (!event.target.matches('.result-go,[data-in-list]') || !['ArrowUp','ArrowDown'].includes(event.key)) return;
    const buttons = [...root.querySelectorAll('.result-go')];
    const index = buttons.indexOf(event.target);
    event.preventDefault();
    buttons[Math.max(0,Math.min(buttons.length-1,index+(event.key==='ArrowDown'?1:-1)))]?.focus();
  });
  return function restore() {
    if (!current()) return;
    const box = root.querySelector('.record-list');
    const list = listFor(current().dataset.list);
    box.scrollTop = list.scroll;
    if (list.reveal) {
      root.querySelector('.result-line[data-current=true]')?.scrollIntoView({block:'nearest'});
      list.reveal = false;
    }
  };
}
