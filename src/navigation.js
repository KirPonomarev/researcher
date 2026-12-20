import { esc } from './html.js';
import { icon, preference, setupTheme } from './workbench.js';
import { normalize } from './collection.js';

const sections = [
  ['ask','Задать вопрос','send'],
  ['lab','Лаборатория','lab',true], ['evidence','Доказательства','evidence',true],
  ['monitor','Мониторинг','pulse',true], ['dossier','Черновик','edit'],
  ['saved','Закладки','bookmark'], ['journal','Журнал','journal',true],
  ['search','Поиск по тексту','search'], ['sources','Источники','archive'],
  ['entities','Сущности','people'], ['relations','Связи','link'], ['timeline','Хронология','clock'],
  ['integrations','Интеграции','grid',true], ['desk','Пульт журналиста','send',true]
];

export function records(engine) {
  return [
    ...(engine.claims?.() ?? []).map(c => ({ id:'claim:'+c.id, title:c.question || c.statement,
      subtitle:c.statement, meta:'Тезис', section:'evidence', keywords:c.category })),
    ...engine.sources().map(s => ({ id:'source:'+s.id, title:s.title, subtitle:s.publisher,
      meta:'Источник', section:'sources', keywords:s.kind })),
    ...engine.entities().map(e => ({ id:'entity:'+e.id, title:e.name, subtitle:e.type,
      meta:'Сущность', section:'entities' }))
  ];
}

const node = selector => document.querySelector(selector);
const navLabel = (label,count) => `<span class="nav-label">${label}</span><small>${count || ''}</small>`;

export function mountShell({ dialog, openDialog, navigate, choose, engine, goToWorkspace }) {
  for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon));
  setupTheme();
  const shell = node('.app-shell');
  const compact = matchMedia('(max-width:1050px)');
  const mobile = node('#mobile-nav');
  const rail = node('.navigation');
  let ways = [];
  let totals = {};
  shell.classList.toggle('collapsed',preference('compact') === 'yes');
  function mount(local) {
    ways = sections.filter(([, , ,advanced]) => local || !advanced)
      .map(([id,label,symbol]) => [id, !local && id === 'dossier' ? 'Досье' : label,symbol]);
    rail.innerHTML = ways.map(([id,label,symbol]) => {
      if (id === 'desk') return `<a id="open-desk" class="way" href="/desk">${icon(symbol)}${label}${icon('upRight')}</a>`;
      const caption = id === 'search' ? 'База' : id === 'integrations' ? 'Инструменты' : '';
      return `${caption ? '<h3>'+caption+'</h3>' : ''}
        <button class="way" data-view="${id}">${icon(symbol)}${navLabel(label)}</button>`;
    }).join('');
    mobile.replaceChildren(...ways.map(([id,label]) => new Option(label,id)));
    mobile.hidden = false;
    const frequent = local ? ['ask','lab','evidence','sources'] : ['ask','search','sources','dossier'];
    const brief = { ask:'Вопрос', lab:'Тезисы', evidence:'Оценки', sources:'Источники', search:'Поиск', dossier:'Досье' };
    node('.bottom').innerHTML = frequent.map(id => {
      const row = ways.find(w => w[0]===id);
      return `<button data-view="${id}">${icon(row[2])}${brief[id]}</button>`;
    }).join('') + `<button data-shell="directory">${icon('menu')}Ещё</button>`;
    if (local) {
      node('#new-case').hidden = node('#workspace-switch').hidden = false;
    } else node('#case-name').textContent = engine().case.title;
  }

  function paint(view, counts) {
    totals = counts;
    shell.classList.toggle('asking', view === 'ask');
    const label = ways.find(row => row[0]===view)?.[1];
    if (!label) return;
    mobile.value = view;
    node('#section-title').textContent = label;
    document.title = label+' · '+engine().case.title+' · Ресерчер';
    for (const button of shell.querySelectorAll('nav button[data-view]')) {
      const key = button.dataset.view;
      if (view === key) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
      const badge = button.querySelector('small');
      if (badge) badge.textContent = counts[key] || '';
    }
  }

  function directory(quick) {
    if (!engine() || dialog.open) return;
    const links = ways.map(([section,title,symbol]) => ({
      title, symbol, section, subtitle: totals[section] ? 'Записей · '+totals[section] : ''
    }));
    links.push({title:'Добавить источник', action:'import', symbol:'file'},
      {title:'Как пользоваться',action:'guide',symbol:'help'});
    if (engine().localWorkspace) {
      links.push({title:'Новое дело',action:'create-workspace',symbol:'plus'});
      for (const option of node('#workspace-picker').options) {
        links.push({ title:option.text, subtitle:option.selected ? 'Открытое дело' : 'Перейти к делу',
          workspace:option.value, symbol:'folder' });
      }
    }
    const index = quick ? records(engine()) : [];
    openDialog(`<div class="palette"><h2 id="dialog-title">${quick?'Поиск по базе':'Все разделы'}</h2>
      <input type="search" id="quick-query" aria-label="Поиск по базе" maxlength="256" placeholder="${quick?'Тезис, источник, фрагмент…':'Название раздела…'}" autocomplete="off">
      <div role="status" id="quick-count"></div><div id="quick-items"></div></div>`);
    const input = node('#quick-query'), container = node('#quick-items');
    let items = [];
    let cursor = 0;
    function populate() {
      const q = normalize(input.value);
      const match = row => normalize([row.title,row.subtitle,row.keywords].join(' ')).includes(q);
      items = links.filter(match);
      if (q && quick) {
        const hits = engine().search({query:q,limit:12}).map(hit => ({
          title:hit.title,subtitle:hit.label+' · '+hit.snippet.replace(/[\x01\x02]/g,''), hit
        }));
        items.push(...index.filter(match),...hits);
      }
      cursor = 0;
      node('#quick-count').textContent = items.length ? 'Найдено '+items.length : 'Ничего не найдено';
      container.innerHTML = items.map((item,i) => `<button class="dialog-row" data-quick="${i}" aria-current="${!i}">
        ${item.symbol ? icon(item.symbol) : ''}<span>${esc(item.title)}
        ${item.meta || item.subtitle ? `<small>${esc(item.meta || item.subtitle)}</small>` : ''}</span></button>`).join('');
      container.scrollTop = 0;
    }
    input.oninput = populate;
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); dialog.close(); return; }
      if (!items.length) return;
      if (event.key === 'Enter') { event.preventDefault(); container.children[cursor].click(); return; }
      if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      container.children[cursor].setAttribute('aria-current','false');
      cursor = (cursor + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      container.children[cursor].setAttribute('aria-current','true');
      container.children[cursor].scrollIntoView({block:'nearest'});
    };
    container.onclick = event => {
      const button = event.target.closest('[data-quick]');
      if (!button) return;
      const item = items[button.dataset.quick];
      dialog.close();
      if (item.action) node(`[data-action="${item.action}"]`).click();
      else if (item.workspace) goToWorkspace(item.workspace);
      else if (item.hit) choose('fragment',item.hit);
      else if (item.id) choose('jump',item.id);
      else if (item.section === 'desk') location.assign('/desk');
      else navigate(item.section);
    };
    populate();
    input.focus();
  }

  shell.addEventListener('click', event => {
    const task = event.target.closest('[data-shell]')?.dataset.shell;
    if (task === 'rail' && !compact.matches) {
      const closed = shell.classList.toggle('collapsed');
      preference('compact',closed ? 'yes':'no');
      node(closed ? '.open-rail' : '.brand-line button').focus();
    } else if (task) directory(task === 'quick');
  });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.code === 'KeyK' && !dialog.open) {
      event.preventDefault();
      directory(true);
    }
  });
  mobile.addEventListener('change', () => {
    if (mobile.value === 'desk') location.assign('/desk');
    else navigate(mobile.value);
  });
  node('.skip-link').onclick = event => { event.preventDefault(); node('#view-root').focus(); };
  return { mount, paint };
}
