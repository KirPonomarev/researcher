import { answerQuestion, watchKeywords } from './answer.js';
import { askView, challenge, deeper, plainReport, report, watchForm } from './ask-view.js';
import { api } from './local-client.js';
import { claimForm } from './workspace-view.js';

// The question and unfinished edits live in this tab only. Opening a document
// or moving to the lab and back must not submit another review.
export function questionUI({ root, render, openDialog, download, announce, invalidateOverview, openRun, discover }) {
  const ui = { draft:'', recent:[], result:null, panel:'' };
  let engine;
  const field = () => root.querySelector('#question');
  const panel = () => root.querySelector('#ask-panel');

  function show(index) {
    engine = index;
    if (ui.result) {
      const old = ui.result.claim;
      const size = engine.sources().length;
      const claims = engine.claims?.() || [];
      if (claims.length !== ui.result.count || size !== ui.result.size || (old && !claims.includes(old))) {
        ui.result = lookup(ui.result.query);
        ui.panel = '';
      }
    }
    return askView(engine,ui);
  }

  function lookup(query) {
    return { query, ...answerQuestion(engine,query), size:engine.sources().length, count:engine.claims?.().length || 0 };
  }

  function adjust(input) {
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
    input.form.querySelector('[type=submit]').disabled = !input.value.trim();
    const previous = root.querySelector('.asked');
    if (previous) previous.hidden = ui.result.query === input.value.trim();
  }

  function ready(focus) {
    const input = field();
    adjust(input);
    if (ui.panel) paintPanel();
    if (!document.querySelector('dialog[open]') && !ui.result && matchMedia('(pointer:fine)').matches &&
        (focus || document.activeElement === document.body)) input.focus({preventScroll:true});
  }

  function ask(query) {
    ui.panel = '';
    ui.draft = query;
    ui.result = query ? lookup(query) : null;
    if (query) ui.recent = [query,...ui.recent.filter(q => q !== query)].slice(0,3);
    render(true);
    (root.querySelector('#answer-title') || field()).focus({preventScroll:true});
  }

  function paintPanel() {
    const box = panel();
    const result = ui.result;
    if (!box || !result) return;
    for (const control of root.querySelectorAll('.ask-actions [aria-controls]')) {
      control.setAttribute('aria-expanded',String(ui.panel === control.dataset.ask));
    }
    box.hidden = !ui.panel;
    if (ui.panel === 'report') box.innerHTML = report(result);
    else if (ui.panel === 'deepen') box.innerHTML = deeper(result,engine);
    else if (ui.panel === 'watch') {
      box.innerHTML = watchForm(result.keywords ?? watchKeywords(engine,result.query),result.intervalMin);
      if (result.watched) box.querySelector('#watch-status').textContent = result.watched;
    } else if (ui.panel === 'challenge') {
      if (result.run) box.innerHTML = challenge(result.run);
      else if (result.error) {
        box.innerHTML = '<p role="alert"></p><button class="button" data-ask="retry">Повторить проверку</button>';
        box.querySelector('p').textContent = result.error;
      } else box.textContent = 'Сверяю возражения с источниками…';
    } else box.replaceChildren();
  }

  async function review(result) {
    if (result.pending || result.run) return;
    result.pending = true;
    try {
      const run = await api('runs',{ ids:[result.claim.id], limits:{ rounds:2 } });
      invalidateOverview();
      if (run.state !== 'completed') throw new Error(run.error || 'Проверка прервана. Подробности в лаборатории.');
      if (run.result[0]?.revision !== result.claim.revision) throw new Error('Тезис изменился. Обновите страницу для новой проверки.');
      result.run = run;
    } catch (error) {
      result.error = error.message;
    } finally {
      result.pending = false;
      if (result === ui.result && ui.panel === 'challenge') paintPanel();
    }
  }

  function toggle(key) {
    ui.panel = ui.panel === key ? '' : key;
    paintPanel();
    if (ui.panel === 'challenge') void review(ui.result);
    if (ui.panel) {
      const box = panel();
      const bounds = box.getBoundingClientRect();
      if (bounds.top + Math.min(bounds.height,245) > root.getBoundingClientRect().bottom) {
        root.querySelector('.ask-actions').scrollIntoView({block:'start'});
      }
    }
  }

  async function watch(form, result) {
    const feedback = form.querySelector('button');
    if (feedback.disabled) return;
    const query = form.elements.keywords.value.trim();
    const status = root.querySelector('#watch-status');
    if (!/[\p{L}\p{N}]/u.test(query)) {
      status.textContent = 'Введите слово или число для поиска.';
      form.elements.keywords.focus();
      return;
    }
    const intervalMin = Number(form.elements.interval.value);
    feedback.disabled = true;
    try {
      const current = await api('monitor');
      const existing = current.watches.find(row => row.route === 'archive' && row.query === query);
      if (existing?.enabled) {
        status.textContent = 'Уже отслеживается каждые ' + existing.intervalMin + ' мин. Изменить расписание можно в мониторинге.';
        return;
      }
      const data = await api('watches',{route:'archive',query,intervalMin,rerun:Boolean(existing?.rerun)});
      invalidateOverview();
      if (!data.watches.some(w => w.query === query && w.route === 'archive' && w.enabled)) {
        throw new Error('Проверьте расписание в мониторинге.');
      }
      result.keywords = query;
      result.intervalMin = intervalMin;
      result.watched = 'Наблюдение за «' + query + '» включено. Интервал — ' + intervalMin + ' мин. Результаты появятся в мониторинге.';
      status.textContent = result.watched;
      if (!status.isConnected) announce(result.watched);
    } catch (error) {
      status.textContent = error.message;
      if (!status.isConnected) announce(error.message);
    } finally {
      feedback.disabled = false;
    }
  }

  document.addEventListener('click', event => {
    const target = event.target.closest('button[data-ask]');
    if (!target || !field()) return;
    const { ask:task, text } = target.dataset;
    const result = ui.result;
    switch (task) {
      case 'clear': ask(''); break;
      case 'example': ask(text); break;
      case 'claim':
        openDialog(claimForm());
        document.querySelector('#claim-form [name=question]').value = result.query;
        document.querySelector('#claim-form [name=statement]').focus();
        break;
      case 'discover': discover(result.query); break;
      case 'run': void openRun(result.run).catch(error => announce(error.message)); break;
      case 'retry': result.error = ''; paintPanel(); void review(result); break;
      case 'save': download('researcher.txt',new Blob([plainReport(result)],{type:'text/plain;charset=utf-8'})); break;
      case 'print':
        if (window.webkit?.messageHandlers?.printReport) window.webkit.messageHandlers.printReport.postMessage(null);
        else window.print();
        break;
      default: toggle(task);
    }
  });
  window.addEventListener('resize', () => {
    const input = field();
    if (input) adjust(input);
  });
  root.addEventListener('input', ({target}) => {
    if (target.id !== 'question') return;
    ui.draft = target.value;
    adjust(target);
  });
  root.addEventListener('keydown', event => {
    if (event.target.id !== 'question' || event.isComposing || event.shiftKey || event.key !== 'Enter') return;
    event.preventDefault();
    if (event.target.value.trim()) event.target.form.requestSubmit();
  });
  root.addEventListener('submit', event => {
    if (event.target.id === 'ask-form') {
      event.preventDefault();
      const query = field().value.trim();
      if (query) ask(query);
    } else if (event.target.id === 'ask-watch') {
      event.preventDefault();
      void watch(event.target,ui.result);
    }
  });
  return { show, ready };
}
