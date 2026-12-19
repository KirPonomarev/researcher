import { WorkspaceError, text } from '../../scripts/workspace-primitives.mjs';
import { hash } from '../protocol.mjs';

export const examples = {
  check: 'Волк — санитар леса? Какую роль играют паразиты?',
  watch: 'Когда «Меридиан» приобрёл долю в Северном терминале?',
  search: 'Северный терминал',
  isolated: 'Проверить анонимное сообщение о дате сделки'
};

export const sampleSpeech = {
  transcribe(id) {
    if (!Object.hasOwn(examples, id)) throw new WorkspaceError('Неизвестный образец.');
    return examples[id];
  }
};

// The server supplies the local principal. No chat identifiers or transport
// credentials are accepted in a web command. Voice IDs refer to fixtures only.
export async function planCommand(input, claims, speech = sampleSpeech) {
  const { kind, profile } = input;
  if (!['check','search','watch'].includes(kind) || !['open','isolated'].includes(profile)) {
    throw new WorkspaceError('Выберите задачу и режим.');
  }
  if (input.voice != null && (input.text != null || typeof input.voice !== 'string')) {
    throw new WorkspaceError('Укажите один способ ввода.');
  }
  const query = text(input.voice == null ? input.text : await speech.transcribe(input.voice), 400, 'запрос');
  if (!/[\p{L}\d]/u.test(query)) throw new WorkspaceError('Введите вопрос или поисковую фразу.');
  const spec = { version: 1, kind, profile, query, input: input.voice == null ? 'text' : 'voice' };
  let steps;
  if (profile === 'isolated') {
    // Limit this exercise to a known safe task. No passthrough of arbitrary prompts.
    if (kind !== 'check' || query !== examples.isolated) {
      throw new WorkspaceError('Для изолированной проверки доступен только учебный образец.');
    }
    steps = ['Проверить пакет и контрольную сумму', 'Оценить сообщение локально', 'Дождаться решения редактора'];
  } else if (kind === 'watch') {
    if (!/терминал|меридиан|ст-80/iu.test(query)) throw new WorkspaceError('Учебная лента доступна по сделке с Северным терминалом.');
    spec.interval = input.interval ?? 30_000;
    if (![30_000, 300_000, 1_800_000].includes(spec.interval)) throw new WorkspaceError('Проверьте интервал.');
    steps = ['Сравнивать публикации по первоисточнику', 'Сообщать об изменениях даты и доказательств сделки'];
  } else if (kind === 'check') {
    if (!/вол[кч]|лос[ьяеюи]|санитар|эхинокок|toxoplasma|токсоплазм/iu.test(query)) {
      throw new WorkspaceError('Нет подходящих тезисов. Попробуйте поиск по документам или создайте дело в лаборатории.');
    }
    const ids = new Set();
    if (/санитар|лес[ау]?|оздоров/iu.test(query)) ids.add('sanitary-label');
    if (/здоров|популяц|санитар|выбир|охот|артроз/iu.test(query)) {
      ids.add('wolf-selection').add('herd-health');
    }
    if (/паразит|эхинокок|зараж|управл/iu.test(query)) ids.add('lung-parasite').add('wolf-manipulation');
    if (/токсоплазм|toxoplasma|йеллоустон/iu.test(query)) ids.add('other-wolf-parasite');
    if (!ids.size) ids.add('wolf-selection');
    const choices = claims.filter(c => ids.has(c.id));
    if (input.claimIds != null && (!Array.isArray(input.claimIds) || input.claimIds.some(id => !ids.has(id)))) {
      throw new WorkspaceError('Проверьте предложенные тезисы.');
    }
    const selected = choices.filter(c => !input.claimIds || input.claimIds.includes(c.id));
    if (!selected.length || selected.length > 5) throw new WorkspaceError('Выберите от одного до пяти тезисов.');
    spec.claimIds = selected.map(c => c.id);
    steps = selected.map(c => c.question);
  } else {
    steps = ['Найти фрагменты в обоих учебных делах', 'Показать страницы и версии документов'];
  }
  return { spec, steps, confirmation: hash([spec, steps]) };
}
