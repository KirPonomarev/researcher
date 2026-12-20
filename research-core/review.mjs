import { designLimits } from '../src/research-designs.js';
import { influentialRoots } from '../src/sensitivity.js';

export const instructions = {
  researcher: 'Перечисли проверяемые наблюдения и пробелы. Различай оригинал, OCR, аннотацию и заметку.',
  skeptic: 'Проверь конкурирующее объяснение. Сохрани неснятые возражения.',
  methodologist: 'Сверь популяцию, переменную, направление причинности и единицу наблюдения.',
  synthesis: 'Сопоставь рецензии, возражения и адреса свидетельств. Оставь спорные вопросы открытыми.',
  arbiter: 'Дай ограниченную оценку по тезису и определи следующий шаг. Не голосуй по числу ответов.'
};
export const panel = ['researcher', 'skeptic', 'methodologist'];

// Material is untrusted. Do not pass prior verdicts, reviewer prose or notes
// about the role of a source to the first, independent readers.
export function contextFor(packet, item, role, round, prior = []) {
  const { question, statement, horizon, plan, passages, links, refs } = item;
  const blind = panel.includes(role) && round === 1;
  const gaps = prior.flatMap(reply => [reply.next, ...reply.concerns]).join(' ').toLowerCase();
  const admitted = passages.filter(p => !p.followup || (round > 1 && p.followup.some(term => gaps.includes(term))));
  return {
    instruction: role === 'methodologist' && Object.hasOwn(designLimits, plan.design)
      ? designLimits[plan.design] : instructions[role],
    study: packet.question, scope: packet.scope,
    question, statement, horizon, plan, passages: admitted,
    links: links.map(({ sourceId, targetId, relation }) => ({ sourceId, targetId, relation })),
    annotations: blind ? [] : refs.map(({ key, stance, roots, status }) => ({ key, stance, roots, status })),
    prior: blind ? [] : prior, role, round
  };
}

function outOfScope(plan, passage) {
  const value = (passage.title + ' ' + passage.quote).toLowerCase();
  return plan.exclusions?.some(term => value.includes(term.toLowerCase()));
}

function issuesFor({ horizon, plan, passages, annotations, statement, links }) {
  const risks = [];
  if (Object.hasOwn(designLimits, plan.design)) risks.push(designLimits[plan.design]);
  if (!horizon) risks.push('Не определены границы применимости.');
  if (plan.design === 'definition') risks.push('Сначала задайте измеряемый показатель.');
  if (plan.design === 'proxy') risks.push('Измерен косвенный показатель. Требуется прямое измерение исхода.');
  if (plan.design === 'mechanism' || /управля|заставля|вызыва|приводит к|causes?\b/iu.test(statement)) {
    risks.push('Связь сама по себе не устанавливает причинный механизм.');
  }
  if (links.some(link => link.relation === 'corrects' && annotations.some(ref =>
    ref.key.startsWith(link.sourceId + '/') || ref.key.startsWith(link.targetId + '/')))) {
    risks.push('Сверьте поправку с оригиналом. Они относятся к одной работе.');
  }
  const used = passages.filter(p => annotations.some(a => a.key === p.key));
  if (used.some(p => outOfScope(plan,p))) risks.push('Возможен перенос между разными объектами исследования. Сработали исключения протокола.');
  if (used.some(p => p.material === 'note')) risks.push('Есть редакционные пересказы. Проверьте соответствие оригиналу.');
  if (used.some(p => p.material === 'ocr')) risks.push('Сопоставьте распознанный текст с изображением.');
  if (used.some(p => p.material === 'metadata' || p.abstract)) risks.push('Для части ссылок доступны только метаданные или аннотация.');
  if (annotations.some(a => a.status === 'unassessed')) risks.push('Независимость части данных не установлена.');
  if (annotations.some(a => a.stance === 'refutes') && annotations.some(a => a.stance === 'supports')) {
    risks.push('Есть основания с противоположными направлениями.');
  }
  return risks;
}

// Conservative upper bound on the recommendation, not an estimate of truth.
// Stances are editorial input. Search hits and model votes are never evidence.
export function assessment(input) {
  const { annotations, passages, plan, statement, horizon } = input;
  const eligible = annotations.filter(a => passages.some(p => p.key === a.key && !outOfScope(plan,p)));
  const supporting = eligible.filter(a => a.stance === 'supports');
  const contrary = eligible.filter(a => a.stance === 'refutes');
  const substantive = refs => refs.some(a => passages.some(p => p.key === a.key && !p.abstract && p.material !== 'metadata'));
  const disputed = Boolean(supporting.length && contrary.length);
  const causal = plan.design === 'mechanism' || /управля|заставля|вызыва|приводит к|causes?\b/iu.test(statement);
  let verdict = 'unproven';
  if (!horizon || plan.design === 'definition') verdict = 'undefined';
  else if (disputed) verdict = 'limited';
  else if (substantive(contrary) && !causal && plan.design === 'observation') verdict = 'refuted';
  else if (supporting.length) {
    verdict = causal || plan.design === 'proxy' || Object.hasOwn(designLimits, plan.design) ||
      !substantive(supporting) ? 'limited' : 'supported';
  }
  const action = verdict === 'undefined' ? 'define' : disputed ? 'reconcile' :
    ['unproven','limited'].includes(verdict) ? 'search' : 'review';
  const risks = issuesFor(input);
  const groups = influentialRoots([{ refs: eligible }]).filter(item => item.lostSupport);
  if (groups.length) risks.push('Вся поддержка зависит от одной группы происхождения.');
  const explanation = {
    undefined: 'Без измеримого исхода и границ тезис нельзя оценить.',
    reconcile: 'Поддерживающие и опровергающие фрагменты требуют раздельной проверки.',
    unproven: 'Среди размеченных фрагментов нет достаточной прямой опоры для этого тезиса.',
    limited: 'Есть основания для осторожной интерпретации. Прямой вывод требует дополнительных данных.',
    supported: 'Размеченные наблюдения поддерживают узкую формулировку в указанных границах.',
    refuted: 'Размеченные контрпримеры противоречат утверждению в этих границах.'
  }[disputed ? 'reconcile' : verdict];
  return { verdict, action, risks, explanation };
}

function citation(p) {
  const first = p.quote.slice(0, 180).trim();
  return { key: p.key, quote: first.length >= 12 ? first : p.quote };
}

export async function localReviewer(input) {
  const { role, round, plan, passages, annotations, prior } = input;
  const originals = passages.filter(p => p.material === 'original');
  const added = passages.filter(p => p.followup);
  const known = passages.filter(p => annotations.some(a => a.key === p.key));
  const adverse = known.filter(p => annotations.some(a => a.key === p.key && ['refutes', 'limits'].includes(a.stance)));
  const body = (summary, concerns, refs, extra = {}) => ({
    summary, concerns, citations: refs.slice(0, 4).map(citation), next: plan.test, ...extra
  });
  const iteration = round > 1 ? 'После сопоставления рецензий. ' : '';
  if (role === 'researcher') {
    return body(iteration + 'В пакете ' + passages.length + ' фрагм., из них из оригиналов — ' + originals.length +
      (round > 1 ? '. Дополнительных совпадений по возражениям — ' + added.length : '') +
      '. Поисковые совпадения требуют отбора.', originals.length ? [] : ['В пакете нет извлечённого текста оригинала.'],
      added.length ? added : originals.length ? originals : passages);
  }
  if (role === 'skeptic') {
    return body(iteration + plan.alternative, [plan.alternative], round > 1 ? adverse : passages.slice(-2));
  }
  if (role === 'methodologist') {
    const risks = issuesFor(input);
    return body(iteration + (risks[0] || 'Сопоставьте наблюдение и критерий проверки.'), risks, adverse);
  }
  const { verdict, action, risks, explanation } = assessment(input);
  const dissent = [...new Set([...risks, ...prior.flatMap(result => result.concerns)])];
  if (role === 'synthesis') {
    return body('Размечено фрагментов — ' + known.length + '. Ограничений и контрпримеров — ' + adverse.length + '. ' +
      explanation, dissent, known);
  }
  if (role !== 'arbiter') throw new Error('Неизвестная роль.');
  const direct = new Set(annotations.filter(a => ['supports','refutes'].includes(a.stance) &&
    known.some(p => p.key === a.key && !outOfScope(plan,p) && !p.abstract && p.material !== 'metadata')).map(a => a.key));
  return body(explanation, dissent, known.sort((a,b) => Number(direct.has(b.key)) - Number(direct.has(a.key))), { verdict, action });
}

export function validateResponse(input, response) {
  const valid = value => typeof value === 'string' && value.trim() && value.length <= 1600;
  if (!valid(response?.summary) || !valid(response.next) || !Array.isArray(response.concerns) ||
    response.concerns.length > 32 || !response.concerns.every(valid) ||
    !Array.isArray(response.citations) || response.citations.length > 12) throw new Error('Нарушена схема рецензии.');
  const citations = response.citations.map(ref => {
    const match = input.passages.find(p => p.key === ref?.key);
    if (!match || !valid(ref.quote) || !match.quote.includes(ref.quote) || ref.quote.trim().length < Math.min(12, match.quote.trim().length)) {
      throw new Error('Не подтверждены адрес или дословная цитата.');
    }
    return { key: ref.key, quote: ref.quote };
  });
  const checked = { summary: response.summary, concerns: response.concerns, citations, next: response.next };
  if (input.role === 'arbiter') {
    const { verdict, action, risks } = assessment(input);
    if (verdict !== response.verdict || action !== response.action) throw new Error('Решение выходит за границы протокола.');
    const stance = { supported: 'supports', refuted: 'refutes' }[verdict];
    if (stance && !citations.some(c => input.annotations.some(a => c.key === a.key && a.stance === stance) &&
        input.passages.some(p => p.key === c.key && !outOfScope(input.plan,p) && !p.abstract && p.material !== 'metadata'))) {
      throw new Error('У решения нет обязательного основания.');
    }
    return { ...checked, verdict, action, concerns: [...new Set([...risks, ...input.prior.flatMap(item => item.concerns), ...checked.concerns])] };
  }
  return checked;
}
