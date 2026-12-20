import { icon, setupTheme } from '../workbench.js';

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const time = stamp => new Date(stamp).toLocaleTimeString('ru-RU');
const status = { ready:'В очереди', running:'В работе', failed:'Ошибка', done:'Завершено',
  review:'Решение редактора', cancelled:'Остановлено' };
const stateOf = j => j.state === 'ready' && j.attempts ? 'Ждёт повтора'
  : j.state === 'ready' && j.cursor ? 'Наблюдение' : status[j.state];
let data, example, current, draft, voice, busy = false, revision = 0;
const selected = () => data.jobs.find(j => j.id === current);
const compact = matchMedia('(max-width:760px)');
const search = $('#job-search');

for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
setupTheme();

function showPanel(panel) {
  document.body.dataset.panel = panel;
  for (const b of document.querySelectorAll('#bottom button')) {
    b.setAttribute('aria-current', b.dataset.panel === panel ? 'page' : 'false');
  }
  if (compact.matches) {
    const target = { reader:$('main'), rail:search, trace:$('aside') }[panel];
    if (target !== search) target.focus({ preventScroll:true });
  }
}

function openReader() {
  showPanel('reader');
  $('main').scrollTop = 0;
  $('.space').scrollTop = 0;
}

function toggleRail(closed) {
  document.body.classList.toggle('collapsed', closed);
  $(closed ? '#show-rail' : '#hide-rail').focus();
}

$('#show-rail').onclick = () => toggleRail(false);
$('#hide-rail').onclick = () => toggleRail(true);
for (const b of document.querySelectorAll('#bottom button')) b.onclick = () => showPanel(b.dataset.panel);
showPanel('reader');

function renderJobs() {
  if (!data) return;
  const query = search.value.trim().toLowerCase();
  const jobs = data.jobs.filter(j =>
    [j.spec.query, stateOf(j), j.id].some(field => field.toLowerCase().includes(query)));
  $('#matches').textContent = query ? jobs.length + ' из ' + data.jobs.length : data.jobs.length;
  $('#examples').hidden = Boolean(query);
  $('#jobs').innerHTML = jobs.map(job => `<button data-job="${esc(job.id)}" aria-current="${job.id === current}">
    <span>${esc(job.spec.query)}</span><small>${stateOf(job)} · ${time(job.created)}</small></button>`).join('')
    || (query ? '<p>Заданий по этому запросу нет.</p>' : '<p>Здесь появятся запуски.</p>');
}

search.oninput = renderJobs;
search.onkeydown = event => {
  if (event.key === 'Enter') $('#jobs button')?.click();
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    $('#jobs button')?.focus();
  }
};
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.code === 'KeyK') {
    event.preventDefault();
    if (compact.matches) showPanel('rail');
    else toggleRail(false);
    search.focus();
    search.select();
  } else if (event.key === 'Escape' && compact.matches && !search.value) {
    showPanel('reader');
  }
});

async function call(body, since) {
  const res = await fetch('/api/v1/desk' + (since == null ? '' : '?since=' + since), body ? { method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify(body) } : {});
  if (res.status === 204) return null;
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error);
  return payload;
}

function clear() {
  draft = null;
  $('#plan').replaceChildren();
  $('#plan').hidden = true;
  $('#prepare').hidden = false;
  $('.hint').hidden = false;
  $('#error').textContent = '';
}

function choose(id) {
  if (!data || busy && example) return;
  current = null;
  example = id;
  voice = null;
  clear();
  $('#query').value = data.examples[id];
  $('#query').readOnly = id === 'isolated';
  $('#private').checked = id === 'isolated';
  $('#pace').hidden = id !== 'watch';
  $('#hint').textContent = {
    check:'Пульт предложит тезисы из научного дела. Перед запуском можно изменить выбор.',
    search:'Поиск по словам в документах обоих учебных дел. Попробуйте «эскроу» или «артроз».',
    watch:'Учебная лента из семи выпусков. Можно подождать или перейти к следующему вручную.',
    isolated:'Изолированный образец. До решения редактора текст останется в кабинете. Внешних подключений нет.'
  }[id];
  for (const b of document.querySelectorAll('[data-kind]')) {
    b.setAttribute('aria-pressed', b.dataset.kind === (id === 'isolated' ? 'check' : id));
  }
  render();
  openReader();
}

function command() {
  return { kind:example === 'isolated' ? 'check' : example,
    profile:example === 'isolated' ? 'isolated' : 'open', interval:Number($('#interval').value),
    ...(voice ? { voice } : { text:$('#query').value }) };
}

async function prepare() {
  const input = command();
  const plan = await call({ action:'plan', ...input });
  if (JSON.stringify(input) !== JSON.stringify(command())) return;
  draft = { input, id:crypto.randomUUID(), ...plan };
  $('#query').value = plan.spec.query;
  $('#prepare').hidden = true;
  $('.hint').hidden = true;
  $('#plan').hidden = false;
  $('#plan').innerHTML = `<h2>${voice ? 'Учебная расшифровка · ' : ''}Подтвердите план</h2>` +
    plan.steps.map((step, i) => plan.spec.claimIds
      ? `<label><input type="checkbox" checked value="${esc(plan.spec.claimIds[i])}">${esc(step)}</label>`
      : `<p>${i + 1}. ${esc(step)}</p>`).join('') +
    '<button class="primary" data-action="submit">Запустить</button>';
  $('#plan').focus({ preventScroll:true });
  $('#plan').scrollIntoView({ block:'nearest' });
}

async function submit() {
  const { id, input, spec } = draft;
  const claimIds = spec.claimIds && [...document.querySelectorAll('#plan input:checked')].map(x => x.value);
  const updated = claimIds && claimIds.length !== spec.claimIds.length
    ? await call({ ...input, action:'plan', claimIds }) : draft;
  const response = await call({ ...input, action:'submit', id, claimIds, confirmation:updated.confirmation });
  clear();
  current = response.id;
  search.value = '';
  await reload();
  openReader();
  $('main').focus({ preventScroll:true });
}

function evidence(c) {
  return `<details><summary>${esc(c.title)} · с. ${esc(c.page)}</summary>
    <div class="detail"><small>Версия ${esc(c.version)}${c.received ? ' · получено ' + esc(c.received) : ''}
    ${c.published ? ' · опубликовано ' + esc(c.published) : ''}${c.root ? ' · группа ' + esc(c.root) : ''}</small>
    ${c.snippet ? '<p>' + esc(c.snippet) + '</p>' : ''}
    <blockquote>${esc(c.quote)}</blockquote>
    ${c.groups?.length ? '<small>Происхождение · ' + esc(c.groups.join(', ')) + '</small>' : ''}
    </div></details>`;
}

function findings(result) {
  return `<p>Локальные правила · ${result.calls} шагов · повторная проверка совпала</p>
    <h2>Предварительные выводы</h2>` +
    result.findings.map(f => `<details><summary><span class="verdict">${esc(data.verdicts[f.verdict])}</span>${esc(f.question)}</summary>
      <div class="detail"><h3>${esc(f.statement)}</h3><p>${esc(f.summary)}</p>
      ${f.limitations.map(x => '<p>' + esc(x) + '</p>').join('')}
      <p>Следующий шаг — ${esc(f.next)}</p>
      ${f.citations.map(evidence).join('')}</div></details>`).join('') +
    `<details><summary>Журнал воспроизведения</summary><small>Запуск ${esc(result.runId)}<br>
    Снимок ${esc(result.corpusDigest)}<br>Результат ${esc(result.resultSignature)}</small></details>`;
}

function renderResult(j) {
  const r = j.result;
  const messages = data.messages.filter(m => m.job === j.id);
  const delivery = data.deliveries.find(m => m.job === j.id);
  const action = (id, label, primary = false) => `<button data-action="${id}" class="${primary ? 'primary' : ''}">${label}</button>`;
  const watching = j.spec.kind === 'watch' && j.state === 'ready';
  const actions = [
    watching && action('next','Следующий выпуск',true),
    j.state === 'review' && action('approve','Одобрить сводку',true),
    j.state === 'failed' && action('retry','Повторить',true),
    ['ready','running','failed','review'].includes(j.state) && action('cancel',j.state === 'review' ? 'Отклонить' : 'Остановить')
  ].filter(Boolean);
  return `<h1 class="question">${esc(j.spec.query)}</h1>
    <p>${stateOf(j)}${watching ? ' · следующий выпуск в ' + time(j.due) : ''}${j.spec.input === 'voice' ? ' · образец речи' : ''}
    ${j.spec.profile === 'isolated' ? ' · изолированная симуляция' : ''}</p>
    ${r && !r.findings ? '<p class="lead">' + esc(r.summary) + '</p>' : ''}
    ${r?.digest ? '<small>Карантин · SHA-256<br>' + esc(r.digest) + '</small>' : ''}
    ${actions.length ? '<div class="actions">' + actions.join('') + '</div>' : ''}
    ${r?.findings ? findings(r) : ''}
    ${r?.hits ? r.hits.map(evidence).join('') : ''}
    ${r?.history ? `<h2>Выпуск ${j.cursor} / ${data.issueCount} · групп происхождения ${r.roots} · повторов ${r.duplicates}</h2>` +
      [...r.history].reverse().map(c => evidence({ ...c, title:data.channels[c.channel] + (c.duplicate ? ' · повтор' : '') + ' / ' + c.title })).join('') : ''}
    <h2>Симулятор Telegram · ${messages.length}</h2>
    ${messages.map(m => '<p class="reply">' + esc(m.body) + '</p>').join('')}
    ${!messages.length ? '<p>Сообщений нет.</p>' : ''}
    ${delivery ? '<p>Доставка · ' + stateOf(delivery) + '</p>' : ''}
    ${delivery?.state === 'failed' ? action('redeliver','Повторить доставку') : ''}`;
}

function render() {
  const j = selected();
  $('#section').textContent = j ? 'Задание ' + j.id.slice(0,8) : 'Новый запрос';
  $('#new').hidden = !j;
  $('#compose').hidden = Boolean(j);
  $('#result').hidden = !j;
  const open = [...document.querySelectorAll('#result details')].filter(el => el.open).map(el => el.querySelector('summary').textContent);
  $('#result').innerHTML = j ? renderResult(j) : '';
  for (const el of document.querySelectorAll('#result details')) el.open = open.includes(el.querySelector('summary').textContent);
  for (const b of document.querySelectorAll('[data-example]')) b.setAttribute('aria-current', !j && b.dataset.example === example);
  renderJobs();
  const trail = data.events.filter(e => e.job === current).reverse();
  $('#trace').innerHTML = '<ol>' + (j ? trail.map(e => `<li><time>${time(e.at)}</time>${esc(e.note)}</li>`)
    : ['Подтвердить запрос', 'Собрать материалы', 'Проверить основания', 'Получить сводку'].map((step,i) => `<li><i>0${i + 1}</i>${step}</li>`)).join('') + '</ol>';
  $('#status').innerHTML = `<dt>Ядро</dt><dd>Локально</dd><dt>В очереди</dt><dd>${data.jobs.filter(x => x.state === 'ready').length}</dd>
    <dt>К доставке</dt><dd>${data.deliveries.length}</dd><dt>Модели</dt><dd>Правила</dd>
    <dt>Telegram</dt><dd>Симуляция</dd><dt>Голос</dt><dd>Образец</dd><dt>Изоляция</dt><dd>${data.isolated ? 'Симуляция' : 'Выкл.'}</dd>`;
  $('#live').textContent = j ? stateOf(j) + '. ' + (trail.at(-1)?.note ?? '') : '';
}

async function reload(force = true) {
  const before = ++revision;
  const updated = await call(null, force ? null : data?.revision);
  if (before !== revision || !updated) return;
  data = updated;
  if (!example) choose('check');
  else render();
}

async function run(fn) {
  if (busy) return;
  busy = true;
  revision++;
  $('#error').textContent = '';
  try { await fn(); }
  catch (error) { $('#error').textContent = error.message; }
  finally { busy = false; }
}

$('#compose').onsubmit = e => { e.preventDefault(); run(prepare); };
$('#query').oninput = () => { voice = null; clear(); };
$('#interval').onchange = clear;
$('#private').onchange = e => choose(e.target.checked ? 'isolated' : 'check');
$('#voice').onclick = () => { voice = example; clear(); run(prepare); };
$('#new').onclick = () => choose('check');
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || busy || !data) return;
  const { kind, example:sample, job, action } = b.dataset;
  if (kind || sample) choose(kind || sample);
  if (job) { clear(); current = job; render(); openReader(); $('main').focus({ preventScroll:true }); }
  if (action === 'submit') run(submit);
  else if (action) run(async () => {
    await call({ action, id:current, cursor:selected().cursor });
    await reload();
  });
});

// The initial response supplies the examples and sets the default request.
// Only render() may reveal the form. A failed load is retried by the poller.
await run(reload);
$('#loading').hidden = true;
setInterval(async () => {
  if (!busy && !document.hidden) {
    try { await reload(false); }
    catch { $('#error').textContent = 'Пульт недоступен. Проверьте локальный сервер.'; }
  }
}, 2500);
