import { selectRecord } from './collection.js';
import { api } from './local-client.js';
import { esc } from './views.js';
import { labView, labDialog } from './lab-view.js';
import { monitorView, feedInput, screenDialog } from './monitor-view.js';
import { claimForm } from './workspace-view.js';

export function laboratoryUI({ root, dialog, engine, render, view, navigate, openDialog, announce, download, updateClaim, selectClaim }) {
  const state = { lab: null, run: null, tab: 'plan', claim: '', exclude: '', monitor: null, discovery: '' };
  let error = '';
  let loading = false;
  let generation = 0;
  const active = () => ['lab', 'monitor'].includes(view());
  function invalidate() {
    generation++;
    state.lab = state.monitor = null;
    error = '';
  }

  async function load() {
    if (loading) return;
    loading = true;
    const request = generation;
    const current = view();
    try {
      const result = await api(current);
      if (request === generation) {
        state[current] = result;
        if (current === 'lab') {
          const id = state.run?.id ?? result.runs[0]?.id;
          if (id) state.run = await api('runs/' + id);
        }
      }
    } catch (e) { error = e.message; }
    finally {
      loading = false;
      if (active()) render();
    }
  }

  function show() {
    if (error) return `<p role="alert">${esc(error)}</p><button class="button" data-lab="refresh">Повторить</button>`;
    if (!state[view()]) {
      void load();
      return '<p role="status">Открываем данные исследования…</p>';
    }
    if (view() === 'lab') return labView(engine(),state);
    const html = monitorView(state.monitor,state.discovery);
    state.discovery = '';
    return html;
  }

  async function showRun(run) {
    state.run = run;
    state.tab = 'review';
    state.lab = await api('lab');
    if (!run.packet.branches.some(b => b.id === state.claim)) state.claim = run.packet.branches[0].id;
    selectRecord('review',state.claim,true);
    if (view() !== 'lab') navigate('lab');
    else render(true);
  }

  function configure(form) {
    const remote = form.elements.route.value !== 'archive';
    const periodic = Number(form.elements.intervalMin.value) > 0;
    form.querySelector('[data-consent]').hidden = !remote;
    form.elements.consent.required = remote;
    form.querySelector('[data-rerun]').hidden = remote || !periodic;
    form.elements.query.placeholder = remote ? (form.elements.route.value === 'search' ? 'Поисковые слова на английском' : '15232731') : 'Ключевое слово или фраза';
    form.querySelector('button').textContent = periodic ? 'Включить' : 'Искать';
  }

  async function handle(target) {
    const { lab: task, id } = target.dataset;
    switch (task) {
      case 'tab': state.tab = id; break;
      case 'role': {
        const step = [...root.querySelectorAll('.lab-step')].reverse().find(s => s.dataset.role === id);
        if (step) {
          step.parentElement.open = true;
          step.open = true;
          step.querySelector('summary').focus();
          step.scrollIntoView({block:'center'});
        }
        return;
      }
      case 'branch': case 'inspect':
        state.claim = id;
        if (task === 'inspect') { state.tab = 'plan'; selectRecord('lab',id,true); }
        break;
      case 'evidence': selectClaim(id); navigate('evidence'); return;
      case 'protocol': case 'accept': case 'launch': openDialog(labDialog(task,state,id)); return;
      case 'derive': {
        const item = (state.tab === 'review' ? state.run.packet : state.lab).branches.find(b => b.id === id);
        openDialog(claimForm());
        const form = dialog.querySelector('#claim-form');
        form.dataset.parent = id;
        form.elements.statement.value = item.plan.alternative;
        form.elements.question.value = 'Как проверить альтернативное объяснение?';
        form.elements.category.value = 'Альтернатива · ' + item.plan.title.slice(0,90);
        form.elements.horizon.value = item.horizon ?? '';
        form.elements.reasoning.value = item.plan.test;
        return;
      }
      case 'draft':
        openDialog(claimForm());
        dialog.querySelector('[name="question"]').value = state.lab.drafts[Number(id)];
        return;
      case 'refresh': invalidate(); break;
      case 'history': await showRun(await api('runs/' + id)); return;
      case 'resume': await showRun(await api('runs/' + id + '/resume', {})); return;
      case 'replay': {
        const { matched } = await api('runs/' + id + '/replay', {});
        announce(matched ? 'Сохранённые ответы воспроизведены. Решения совпали.' : 'Обнаружено расхождение решений.');
        return;
      }
      case 'trace':
        download('research-run-' + id + '.json', new Blob([JSON.stringify(state.run,null,2)], { type:'application/json' }));
        return;
      case 'screen': openDialog(screenDialog(state.monitor.items.find(item => item.id === id))); return;
      case 'pause': state.monitor = await api('watches/' + id + '/pause',{}); break;
      case 'prefill': {
        const form = root.querySelector('[data-labform="discover"]');
        const record = state.monitor.watches.find(row => row.id === id);
        for (const key of ['route','intervalMin','query']) form.elements[key].value = record[key];
        form.elements.consent.checked = false;
        form.elements.rerun.checked = Boolean(record.rerun);
        configure(form);
        form.elements.query.focus();
        return;
      }
      default: return;
    }
    render();
    const focus = [...root.querySelectorAll('button[data-lab]')].find(b => b.dataset.lab === task && b.dataset.id === id);
    if (task === 'inspect' || (task === 'branch' && matchMedia('(max-width:760px)').matches)) root.querySelector('.lab-reading')?.focus();
    else focus?.focus({ preventScroll: true });
  }

  async function save(form) {
    const data = new FormData(form);
    const values = Object.fromEntries(data);
    const { labform, id, version } = form.dataset;
    switch (labform) {
      case 'launch': {
        const run = await api('runs', { ids: values.branch ? [values.branch] : undefined, limits: { rounds: Number(values.rounds) } });
        dialog.close();
        await showRun(run);
        announce(run.state === 'completed' ? 'Проверка завершена. Решения ожидают редактора.' : run.error);
        return;
      }
      case 'protocol':
        await api('protocol/' + id, { ...values, exclusions: values.exclusions.split(',').filter(Boolean),
          queries: data.getAll('queries'), version: Number(version) });
        state.lab = await api('lab');
        announce('Новая версия протокола сохранена.');
        break;
      case 'accept': {
        const runId = state.run.id;
        updateClaim(await api('runs/' + runId + '/accept', { ...values, claimId: id }));
        state.run = await api('runs/' + runId);
        state.lab = await api('lab');
        announce('Редакция сохранена. Запуск войдёт в досье.');
        break;
      }
      case 'feed': state.monitor = await api('discover', await feedInput(values.feed)); break;
      case 'discover': {
        const intervalMin = Number(values.intervalMin);
        state.monitor = await api(intervalMin ? 'watches' : 'discover', { ...values, intervalMin,
          consent: data.has('consent'), rerun: data.has('rerun') });
        state.lab = null;
        if (state.monitor.events[0]?.runId) state.run = null;
        announce(intervalMin ? 'Расписание включено.' : 'Поиск записан в журнал.');
        break;
      }
      case 'screen':
        state.monitor = await api('screen/' + id, values);
        if (values.decision === 'included') {
          const corpus = await api('workspace');
          for (const source of corpus.sources) if (!engine().source(source.id)) engine().addSource(source);
          state.lab = null;
        }
        announce('Решение записано в журнал.');
        break;
    }
    if (dialog.open && dialog.contains(form)) dialog.close();
    if (active()) render();
  }

  document.addEventListener('click', event => {
    const target = event.target.closest('button[data-lab]');
    if (!target || !active()) return;
    if (['history','resume','replay','pause'].includes(target.dataset.lab)) target.disabled = true;
    void handle(target).catch(e => announce(e.message)).finally(() => { target.disabled = false; });
  });
  document.addEventListener('change', ({target}) => {
    if (target.dataset.labField === 'exclude') {
      state.exclude = target.value;
      render();
      root.querySelector('[data-lab-field="exclude"]')?.focus({ preventScroll:true });
    }
  });
  document.addEventListener('input', ({target}) => {
    if (target.form?.dataset.labform !== 'discover' || target.name === 'consent') return;
    if (target.name !== 'rerun') target.form.elements.consent.checked = false;
    configure(target.form);
  });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!form.dataset.labform) return;
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const feedback = form.querySelector('.form-feedback');
    feedback.textContent = 'Выполняем…';
    void save(form).then(() => { feedback.textContent = ''; }).catch(e => {
      feedback.textContent = e.message;
      if (!form.isConnected) announce(e.message);
    }).finally(() => { button.disabled = false; });
  });

  return { show, invalidate, showRun, discovery(query) { state.discovery = query; },
    select(id) { state.claim = id; state.tab = 'plan'; } };
}
