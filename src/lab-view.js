import { collection } from './collection.js';
import { icon } from './workbench.js';
import { esc, action } from './views.js';
import { stances, verdicts } from './study.js';
import { sensitivity } from './sensitivity.js';

const roleNames = { researcher: 'Исследователь', skeptic: 'Критик', methodologist: 'Методолог', synthesis: 'Синтез', arbiter: 'Арбитр' };
const designs = { definition: 'Определение', observation: 'Наблюдение', proxy: 'Косвенный показатель', mechanism: 'Причинный механизм' };
const stages = { pending: 'В очереди', running: 'Выполняется', interrupted: 'Прерван', blocked: 'Остановлен', waiting: 'Нужен повтор', completed: 'Завершён' };
const materials = { original: 'Оригинал', note: 'Редакционная заметка', ocr: 'Распознано', metadata: 'Карточка каталога' };
const steps = { define: 'Уточнить определение', search: 'Найти данные', reconcile: 'Разобрать противоречие', review: 'Передать редактору' };
const time = date => new Date(date).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
const btn = (label, key, id = '', style = '') => `<button type="button" class="button ${style}" data-lab="${key}" data-id="${esc(id)}">${esc(label)}</button>`;
const option = (k, title, active) => `<option value="${esc(k)}"${k === active ? ' selected' : ''}>${esc(title)}</option>`;
const title = b => b.plan.title === 'Рабочее утверждение' ? b.question : b.plan.title;
const source = ref => action(ref.title + ' · ' + ref.label, 'open-source', { id: ref.sourceId, page: ref.page }, 'lab-ref');
const list = a => `<ul class="lab-list">${a.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`;

function dots(refs, lost = []) {
  return `<span class="lab-marks">${refs.map(ref => {
    const state = lost.includes(ref.key) ? 'lost' : ref.stance;
    const label = (state === 'lost' ? 'Исключено' : stances[state]) + ' · ' + ref.title;
    return `<i class="lab-mark ${esc(state)}" role="img" aria-label="${esc(label)}" title="${esc(label)}"></i>`;
  }).join('') || '<span class="lab-muted">Нет ссылок</span>'}</span>`;
}

function tree(items) {
  const output = [];
  const seen = new Set();
  function add(item, level) {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    output.push({ item, level });
    for (const child of items.filter(b => b.plan.parentId === item.id)) add(child, level + 1);
  }
  for (const item of items.filter(i => !i.plan.parentId)) add(item, 0);
  for (const item of items) add(item, 0);
  return output;
}

function planDetails(item, lab, claim) {
  const { plan, id } = item;
  const facts = item.refs.map(ref => lab.facts[ref.sourceId]).find(Boolean);
  return `<div class="lab-reading" tabindex="-1">
    <div class="company-line"><span class="monogram">${icon('lab')}</span>${esc(title(item))}</div>
    <h2 class="record-title">${esc(item.question)}</h2>
    <p class="lead">${esc(item.statement)}</p>
    <div class="metadata"><span class="tag">${esc(designs[plan.design])}</span>
      <span>Редакция ${item.revision}</span><span>Фрагменты · ${item.refs.length}</span><span>Локальные правила</span></div>
    <div class="toolbar">${btn('Проверить гипотезу','launch',id,'button-primary')}${btn('Протокол','protocol',id)}${btn('Доказательства','evidence',id)}</div>
    <section class="next-step"><h2>${icon('arrow')} Следующий шаг</h2><p>${esc(plan.test)}</p></section>
    ${claim?.reasoning ? `<h3>${esc(verdicts[claim.verdict])}</h3><p>${esc(claim.reasoning)}</p>` : ''}
    <h3>Границы вывода</h3><p>${esc(item.horizon || 'Границы ещё не заданы')}</p>
    <h3>Другое объяснение</h3><p>${esc(plan.alternative)}</p>
    ${btn('Создать ветку из альтернативы','derive',id,'button-quiet branch-action')}
    <details class="lab-fold"><summary>План поиска · три запроса</summary>
      ${list(plan.queries.map((q,i) => ['Основной', 'Ограничения', 'Альтернатива'][i] + ' · ' + q))}</details>
    <details class="lab-fold" open><summary>Привязанные фрагменты · ${item.refs.length}</summary>
      ${facts ? `<p>Наблюдения · ${esc(facts.site)}<br>Организация · ${esc(facts.affiliation)}</p>` : ''}
      ${item.refs.map(ref => `<div class="lab-cite">${dots([ref])}${source(ref)}</div>`).join('') || 'Добавьте свидетельства в карточке тезиса.'}
    </details>
  </div>`;
}

function testView(lab, excluded) {
  const rows = sensitivity(lab.branches, excluded);
  const target = lab.roots.find(r => r.root === excluded);
  return `<section class="lab-stress">
    <h2>Что изменится без одного источника?</h2>
    <p>Временно исключите связанные работы и поправки. Оценки в деле сохранятся.</p>
    <label class="field">Исключить группу
      <select data-lab-field="exclude">${option('','Оставить все источники', excluded)}
      ${lab.roots.map(r => option(r.root, r.titles.join(' + '), excluded)).join('')}</select>
    </label>
    <div aria-live="polite">
      <div class="lab-summary">${target ? `<strong>${target.affected} из ${rows.length}</strong> требуют пересмотра. Потеряли все фрагменты в пользу — ${target.lostSupport}.` : 'Все исходные связи сохранены.'}</div>
      ${rows.map((row,i) => {
        const item = lab.branches[i];
        const change = !row.affected ? 'Без изменений' : !row.remaining ? 'Нет оставшихся связей' :
          row.withoutSupport ? 'Нет фрагментов в пользу' : 'Перепроверить основания';
        return `<button type="button" class="lab-impact ${row.affected ? 'affected' : ''}" data-lab="inspect" data-id="${esc(item.id)}">
          <span>${esc(title(item))}</span>${dots(item.refs,row.removed)}<span>${change}</span></button>`;
      }).join('')}
    </div>
    <p class="lab-muted">● В пользу　▲ Ограничение　□ Контекст　◆ Против　× Исключено</p>
    <p class="lab-muted">Расчёт использует известные связи версий, поправок и наборов данных. Разные публикации могут зависеть друг от друга.</p>
  </section>`;
}

function transcript(run, item) {
  const replies = run.receipts.filter(r => r.claimId === item.id);
  const trace = (role, receipt) => `<details class="lab-step" data-role="${esc(role)}">
    <summary>${esc(roleNames[role])} <small>${esc(receipt.model)} · ${receipt.state === 'done' ? 'Готово' : esc(receipt.state)}</small></summary>
    <p>${esc(receipt.output?.summary || receipt.error || 'Ожидание ответа')}</p>
    ${(receipt.output?.citations || []).map(c => {
      const passage = item.passages.find(p => p.key === c.key);
      return passage ? `<blockquote>${esc(c.quote)}<br><small>${esc(materials[passage.material])}</small> ${source(passage)}</blockquote>` : '';
    }).join('')}
    <small>${esc(receipt.provider)} · ${esc(receipt.mode)} · ${esc(receipt.prompt.slice(0, 12))} · попытка ${receipt.attempt}</small>
  </details>`;
  return [...new Set(replies.map(r => r.key.split('/')[1]))].map(round => `<details class="lab-fold">
    <summary>Раунд ${esc(round)} · ${round === '1' ? 'Независимые рецензии' : 'Повторная проверка'}</summary>
    ${replies.filter(r => r.key.endsWith('/' + round)).map(r => trace(r.key.split('/')[0],r)).join('')}
  </details>`).join('');
}

function reviewDetails(item, run, lab) {
  const result = run.result?.find(r => r.id === item.id);
  const accepted = run.decisions.find(d => d.claimId === item.id);
  const current = lab.branches.find(b => b.id === item.id);
  const stale = current?.revision !== item.revision || current?.plan.version !== item.plan.version || run.packet.version.digest !== lab.corpus;
  const lead = item.refs.find(r => r.stance === 'refutes') ?? item.refs.find(r => r.stance === 'supports') ??
    item.refs.find(r => r.stance === 'limits');
  const roles = Object.keys(roleNames).filter(role => run.receipts.some(r => r.claimId === item.id && r.key.startsWith(role + '/')));
  return `<article class="lab-reading" tabindex="-1">
    <div class="lab-kicker">${esc(title(item))} · ${result ? 'рекомендация' : 'проверка'}</div>
    <h2 class="record-title">${esc(result ? verdicts[result.verdict] : stages[run.state])}</h2>
    <p><b>Тезис</b> · ${esc(item.statement)}</p>
    ${roles.length ? `<div class="lab-route" aria-label="Роли в последнем раунде">${roles.map(role =>
      `<button type="button" data-lab="role" data-id="${role}">${roleNames[role]}</button>`).join('')}</div>` : ''}
    ${result ? `<p>${esc(result.summary)}</p>
      ${lead?.note ? `<p class="lab-muted">${esc(stances[lead.stance])} · ${esc(lead.note)}</p>${source(lead)}` : ''}
      <div class="lab-method"><h3>${esc(steps[result.action])}</h3><p>${esc(result.next)}</p></div>
      <details class="lab-fold" open><summary>Возражения и ограничения · ${result.concerns.length}</summary>${list(result.concerns)}</details>` : ''}
    <details class="lab-fold"><summary>Основания решения · ${item.refs.length}</summary>
      ${item.refs.map(r => `<div class="lab-evidence"><b>${esc(stances[r.stance])}</b> ${source(r)}<p>${esc(r.note)}</p></div>`).join('') || 'Пока нет размеченных свидетельств.'}</details>
    <details class="lab-fold"><summary>Поиск и новые фрагменты · ${item.candidates.length}</summary>
      ${list(item.searches.map(s => '«' + s.query + '» · ' + s.hits.length + (s.truncated ? '+' : '') + ' фрагм.'))}
      ${item.followup?.length ? `<p>Для повторного раунда · ${item.followup.map(row => esc(row.query)).join(', ')}</p>` : ''}
      <p class="lab-muted">Кандидаты из поиска и связанных работ требуют проверки.</p>
      ${item.passages.filter(p => item.candidates.includes(p.key)).map(p => `<div class="lab-evidence"><b>${esc(materials[p.material])}</b> ${source(p)}</div>`).join('')}
    </details>
    ${transcript(run,item)}
    ${result ? `<p class="lab-muted">${result.stop === 'stable' ? 'Оценка и возражения повторились. Новых оснований нет.' : result.stop === 'limit' ? 'Достигнут лимит раундов.' : 'Нет открытых возражений.'}</p>` : ''}
    ${accepted ? `<p class="lab-approved">Редактор принял решение · редакция ${accepted.revision}</p>` :
      stale ? '<p class="lab-warning">После запуска изменились данные. Для принятия повторите проверку.</p>' : ''}
    <div class="toolbar">${result && !accepted && !stale ? btn('Принять в новую редакцию','accept',item.id,'button-primary') : ''}
      ${btn('К доказательствам','evidence',item.id)}${btn('Создать ветку из альтернативы','derive',item.id,'button-quiet')}</div>
  </article>`;
}

function runBar(run) {
  const origin = { editor: 'Редактор', monitor: 'Мониторинг', 'check-api/v1': 'Локальный API' }[run.packet.origin] ?? 'Запуск';
  return `<div class="lab-runbar"><div><strong>${esc(stages[run.state])}</strong> · ${esc(time(run.created))} · ${run.receipts.length} шагов
    <small>${esc(run.id.slice(0, 8))} · ${esc(origin)}</small></div>
    <div class="toolbar">${run.state === 'completed' ? btn('Воспроизвести','replay',run.id) : ''}
      ${['pending','waiting','interrupted'].includes(run.state) ? btn('Продолжить','resume',run.id) : ''}
      ${btn('Скачать JSON','trace',run.id,'button-quiet')}</div>
    ${run.error ? `<p class="lab-warning">${esc(run.error)}</p>` : ''}</div>`;
}

export function labView(engine, state) {
  const { lab, run, tab } = state;
  const current = tab === 'review' ? run : null;
  const items = current ? current.packet.branches : lab.branches;
  const claims = new Map(engine.claims().map(row => [row.id,row]));
  const labels = { plan: 'Тезисы', review: 'Разбор', stress: 'Устойчивость', history: 'Запуски' };
  const tabs = `<div class="lab-tabs" aria-label="Вкладки лаборатории">
    ${Object.entries(labels).map(([id,label]) => `<button type="button" data-lab="tab" data-id="${id}" aria-pressed="${tab === id}">
      ${label}${id === 'history' && lab.runs.length ? ' · ' + lab.runs.length : ''}</button>`).join('')}
  </div>`;
  const help = `<details class="lab-help"><summary>Как устроена «Мясорубка»</summary>
    <p>Первый раунд использует поисковые фрагменты без сохранённого вердикта. После него синтез и арбитр сверяют размеченные основания. Повторный раунд учитывает возражения. Результат остаётся предложением.</p>
    <p>В этом режиме роли выполняют алгоритмы по заданным правилам. Они проверяют адреса и ограничения разметки. Смысл цитат сверяет редактор. Запросов к моделям нет.</p>
    ${lab.flags.map(flag => `<p class="lab-warning">${esc(flag.message)}</p>`).join('')}
  </details>`;
  const drafts = `<div class="lab-drafts">${lab.drafts.map((q,i) => btn(q, 'draft', i)).join('')}</div>`;
  if ((tab === 'plan' && items.length) || current) {
    return collection({key:current ? 'review' : 'lab', title:current ? 'Разбор проверки' : 'Гипотезы',
      selected:state.claim, tabs, tools:current ? '' : `<button class="icon-btn" data-action="create-claim" title="Добавить тезис" aria-label="Добавить тезис">${icon('plus')}</button>`,
      rows:tree(items).map(({item,level}) => {
        const result = current?.result?.find(r => r.id === item.id);
        const parent = level && items.find(p => p.id===item.plan.parentId);
        return {id:item.id, title:title(item), subtitle:item.question, data:item, mark:'claim:'+item.id,
          keywords:item.statement, meta:result ? verdicts[result.verdict] : parent ? 'Ветка · '+title(parent) : designs[item.plan.design],
          leftover:'Фрагменты · '+item.refs.length};
      }),
      render:({data:item}) => current ? runBar(current) + reviewDetails(item,current,lab) + help :
        planDetails(item,lab,claims.get(item.id)) +
        (lab.drafts.length > 1 ? `<details class="lab-help"><summary>Разобрать исходный вопрос на части</summary>
         <p>Проверьте формулировку перед созданием тезиса.</p>${drafts}</details>` : '') + help
    });
  }
  const history = lab.runs.map(r => `<button type="button" class="lab-impact" data-lab="history" data-id="${esc(r.id)}">
    <span>${esc(time(r.created))} · ${esc(r.id.slice(0,8))}</span><span>${r.branches} тез. · ${r.finished} шагов</span>
    <span>${esc(stages[r.state])} →</span></button>`).join('');
  return `<div class="lab study-view">
    <header class="lab-head"><h1>${esc(engine.study.title)}</h1>
      ${lab.branches.length ? btn('Проверить гипотезу','launch','','button-primary') : ''}</header>
    <p class="page-description">${esc(engine.study.question)}</p>${tabs}
    ${tab === 'history' ? history || '<p>Здесь появятся сохранённые запуски.</p>' :
      tab === 'stress' ? testView(lab,state.exclude) :
      tab === 'review' ? '<p>Запустите первую проверку для разбора рецензий.</p>' :
      `<section class="lab-empty"><h2>С чего начать проверку</h2>
      <p>Выберите часть вопроса и уточните проверяемое утверждение.</p>${drafts}${action('Свой тезис','create-claim')}</section>`}
    ${help}
  </div>`;
}

const submit = label => `<div class="form-feedback" role="alert"></div><button class="button button-primary" type="submit">${label}</button>`;
export function labDialog(task, state, id) {
  const all = state.lab.branches;
  const item = all.find(b => b.id === id);
  if (task === 'launch') return `<h2 id="dialog-title">Проверить гипотезу</h2>
    <p>Проверка зафиксирует текущий корпус, протокол и разметку. Внешние модели выключены.</p>
    <form data-labform="launch">
    <label class="field">Объём проверки<select name="branch">
    ${all.length <= 24 ? option('','Все тезисы · ' + all.length,id) : ''}
    ${all.map(b => option(b.id, title(b),id)).join('')}</select></label>
    <label class="field">Максимум раундов<select name="rounds">
    ${option(1,'Один · без повторной проверки')}${option(2,'Два · с учётом возражений',2)}${option(3,'Три · до стабилизации')}</select></label>
    ${submit('Запустить проверку')}</form>`;
  if (task === 'accept') return `<h2 id="dialog-title">Решение редактора</h2>
    <p>${esc(item.statement)}</p><p><strong>${esc(verdicts[state.run.result.find(r => r.id === id).verdict])}</strong></p>
    <form data-labform="accept" data-id="${esc(id)}">
    <label class="field">Редактор<input name="actor" required maxlength="120"></label>
    <label class="field">Почему вы принимаете эту оценку?<textarea name="note" required maxlength="1500"></textarea></label>
    ${submit('Сохранить редакцию ' + (item.revision + 1))}</form>`;
  const p = item.plan;
  return `<h2 id="dialog-title">Протокол проверки</h2>
    <form data-labform="protocol" data-id="${esc(id)}" data-version="${p.version}">
    <label class="field">Короткое название<input name="title" maxlength="120" value="${esc(p.title)}" required></label>
    <label class="field">Родительский тезис<select name="parentId">${option('','Самостоятельный тезис')}
      ${all.filter(b => b.id !== id).map(b => option(b.id, title(b), p.parentId)).join('')}</select></label>
    <label class="field">Тип вывода<select name="design">${Object.entries(designs).map(([k,v]) => option(k,v,p.design)).join('')}</select></label>
    <label class="field">Альтернативное объяснение<textarea name="alternative" required maxlength="900">${esc(p.alternative)}</textarea></label>
    <label class="field">Различающее наблюдение<textarea name="test" required maxlength="900">${esc(p.test)}</textarea></label>
    <label class="field">Исключить из прямой поддержки по словам в заголовке или выдержке
      <input name="exclusions" maxlength="1200" placeholder="До 12 выражений, через запятую" value="${esc(p.exclusions.join(', '))}"></label>
    ${p.queries.map((q,i) => `<label class="field">${['Основной поиск','Ограничения и опровержения','Проверка альтернативы'][i]}<input name="queries" maxlength="180" required value="${esc(q)}"></label>`).join('')}
    ${submit('Сохранить протокол')}</form>`;
}
