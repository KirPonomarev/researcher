import { stances, verdicts } from '../src/study.js';
import { evidenceLabel } from '../src/inquiry/evidence.js';

// Render only the selected public examples. Show an editorial summary and
// source locators, never the body of an imported publication.
const cell = value => String(value).replace(/\s+/g,' ').replace(/[\\|[\]<>]/g,'\\$&');

function citation(source, passage) {
  const title = cell(evidenceLabel(source));
  const locator = cell(passage.label);
  if (!passage.url) return title + ' · ' + locator;
  const url = new URL(passage.url);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Invalid source URL');
  return title + ' · [' + locator + '](<' + url.href + '>)';
}

export function answerReport(dossiers) {
  const lines = [
    '# От вопроса до источника',
    '',
    'Срез редакционных оценок из демонстрационного приложения. Каждая строка таблицы ведёт к публикации. Подпись указывает, где искать фрагмент.',
    '',
    '[Ресерчер](../README.md) · [Входные вопросы](../examples/questions.json) · [Результаты проверки](verification.json) · [Как повторить](../docs/quality.md)',
    ''
  ];
  for (const { study, query, assessment, sources } of dossiers) {
    lines.push('## ' + query, '', study + ' · редакция ' + assessment.revision + ' от ' + assessment.revisionDate, '',
      '**' + verdicts[assessment.verdict] + '.** ' + assessment.reasoning, '',
      '| Источник и фрагмент | Роль | Почему он важен |',
      '| --- | --- | --- |');
    for (const source of sources) {
      for (const p of source.passages) {
        lines.push('| ' + citation(source,p) + ' | ' + stances[p.stance] + ' | ' + cell(p.note) + ' |');
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}
