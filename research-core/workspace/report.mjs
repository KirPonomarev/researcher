import { stances, verdicts } from '../../src/study.js';

function sourceLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? 'Источник · <' + url.href + '>' : '';
  } catch { return ''; }
}

export function reportMarkdown({ study, asOf, manifest, claims, runs, reviews, discovery }, created, digest) {
  const inline = value => String(value ?? '').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
  const line = value => inline(value).replace(/[\r\n]+/g, ' ');
  const quote = value => String(value ?? '').split('\n').map(part => '> ' + inline(part)).join('\n');
  const lines = [
    '# ' + line(study.title), line(study.question), line(study.scope),
    'Выпуск ' + created + ' · Срез ' + (asOf || 'на момент выпуска'),
    'SHA-256 снимка · `' + digest + '`',
    '## Как проверяли', ...study.protocol.map(step => '- ' + line(step)),
    '## Утверждения и основания'
  ];
  for (const claim of claims) {
    lines.push('### ' + line(claim.question), '**' + verdicts[claim.verdict] + '** · редакция ' + claim.revision,
      'Проверяемый тезис · ' + line(claim.statement), claim.horizon && 'Границы · ' + line(claim.horizon),
      quote(claim.reasoning));
    for (const ref of claim.evidence) {
      lines.push('- **' + stances[ref.stance] + '** · ' + line(ref.title) + ' · ' + line(ref.label) +
        ' · версия ' + ref.version + ' · группа ' + line(ref.independenceGroup),
        line(ref.note), ref.method === 'note' ? 'Редакционная выписка' : line(ref.coverage),
        quote(ref.text), sourceLink(ref.url));
    }
  }
  if (reviews.length) lines.push('## Принятые проверки лаборатории');
  for (const review of reviews) {
    lines.push('### ' + line(review.plan.title), 'Запуск ' + line(review.runId) + ' · SHA-256 `' + review.signature + '`',
      'Альтернатива · ' + line(review.plan.alternative), 'Следующая проверка · ' + line(review.result.next),
      ...review.result.concerns.map(item => '- ' + line(item)),
      ...review.searches.map(search => '- Поиск «' + line(search.query) + '» · ' + search.hits.length + ' фрагм.'));
  }
  if (discovery.length) lines.push('## Поиск новых публикаций', ...discovery.map(event =>
    '- ' + line(event.route) + ' · ' + line(event.query) + ' · ' + line(event.occurredAt) +
    (event.error ? ' · ' + line(event.error) : ' · просмотрено ' + event.screened + ' · новых ' + event.added)));
  lines.push('## Ограничения', ...study.limitations.map(item => '- ' + line(item)),
    '## Снимок корпуса', ...manifest.map(item => '- ' + line(item.id) + ' · версия ' +
      item.version + ' · SHA-256 текста `' + item.projectionSha256 + '`' +
      (item.artifactSha256 ? ' · SHA-256 оригинала `' + item.artifactSha256 + '`' : '')),
    '## Журнал поиска', ...runs.map(run => '- ' + line(run.searchedAt) + ' · ' + line(run.query) +
      ' · ' + run.hits.length + ' фрагментов' + (run.asOf ? ' · срез ' + run.asOf : '')));
  return lines.filter(Boolean).join('\n\n') + '\n';
}
