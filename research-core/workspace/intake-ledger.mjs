import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { decodeTextPages, maxExtractedText } from '../../src/text-extraction.js';
import { WorkspaceError, day, digestPattern, now, putOriginal, sha, text, validDate } from '../storage/primitives.mjs';

const leaseDuration = 150_000;
const extractorVersion = 'pdfjs6.5-tesseract7-utf8-v1';

async function inspectOriginal(bytes, format) {
  if (format !== 'pdf') {
    const pages = decodeTextPages(bytes);
    if (!pages.length || pages.length > 600) throw new WorkspaceError('В файле нет текста или превышен лимит фрагментов.');
    return { format, total: pages.length, extractor: extractorVersion, pageDigests: pages.map(page => sha(page.text)) };
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const parser = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true });
  try {
    const pdf = await parser.promise;
    if (pdf.numPages < 1 || pdf.numPages > 150) throw new WorkspaceError('Поддерживается PDF до 150 страниц.');
    return { format, total: pdf.numPages, extractor: extractorVersion };
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError('PDF повреждён, зашифрован или не читается.');
  } finally {
    await parser.destroy();
  }
}

export function migrateIntake(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intake_attempts (
      token TEXT PRIMARY KEY, intakeId TEXT NOT NULL REFERENCES intake(id), attempt INTEGER NOT NULL,
      started TEXT NOT NULL, updated TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL,
      error TEXT, UNIQUE(intakeId, attempt)
    );
  `);
  if (!db.selectObjects('PRAGMA table_info(intake)').some(row => row.name === 'manifest')) {
    db.exec('ALTER TABLE intake ADD COLUMN manifest TEXT');
  }
  if (!db.selectObjects('PRAGMA table_info(intake_pages)').some(row => row.name === 'digest')) {
    db.exec('ALTER TABLE intake_pages ADD COLUMN digest TEXT');
  }
}

export class IntakeLedger {
  constructor(index, blobs, original, { clock = Date.now } = {}) {
    this.index = index;
    this.db = index.db;
    this.blobs = blobs;
    this.original = original;
    this.clock = clock;
    migrateIntake(this.db);
  }

  intake(id) {
    if (!digestPattern.test(id)) throw new WorkspaceError('Импорт не найден.', 404);
    const row = this.db.selectObject('SELECT * FROM intake WHERE id = ?', [id]);
    if (!row) throw new WorkspaceError('Импорт не найден.', 404);
    return {
      ...row, source: JSON.parse(row.source), manifest: row.manifest && JSON.parse(row.manifest),
      pages: this.db.selectObjects(
        'SELECT page, label, text, method, digest FROM intake_pages WHERE intakeId = ? ORDER BY page', [id]
      )
    };
  }

  list() {
    return this.db.selectObjects(`
      SELECT i.id, i.state, i.source, i.updated, i.error, i.manifest, count(p.page) AS pageCount
      FROM intake i LEFT JOIN intake_pages p ON i.id = p.intakeId GROUP BY i.id ORDER BY i.updated DESC LIMIT 50
    `).map(row => ({
      ...row, source: JSON.parse(row.source), total: row.manifest ? JSON.parse(row.manifest).total : null,
      attempts: this.db.selectObjects(
        'SELECT attempt, started, updated, expires, state, error FROM intake_attempts WHERE intakeId = ? ORDER BY attempt DESC', [row.id]
      ).map(attempt => attempt.state === 'running' && attempt.expires <= this.clock()
        ? { ...attempt, state: 'expired' } : attempt)
    }));
  }

  async start(input) {
    const filename = basename(text(input.filename, 260, 'имя файла'));
    const format = filename.split('.').pop().toLowerCase();
    if (!filename.includes('.') || !['pdf', 'txt', 'md'].includes(format)) {
      throw new WorkspaceError('Поддерживается импорт PDF, TXT и Markdown.');
    }
    if (!validDate(input.published)) throw new WorkspaceError('Проверьте дату публикации.');
    if (typeof input.original !== 'string' || input.original.length > 14_000_000) {
      throw new WorkspaceError('Файл превышает лимит 10 МБ.');
    }
    const bytes = Buffer.from(input.original, 'base64');
    if (!bytes.length || bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== input.original) {
      throw new WorkspaceError('Оригинал пуст или не прошёл проверку формата.');
    }
    const digest = sha(bytes);
    const duplicate = this.index.findDuplicate(digest);
    if (duplicate) return { duplicate };
    const previous = input.previousId && this.index.source(text(input.previousId, 100, 'идентификатор версии'));
    if (input.previousId && (!previous?.local || this.index.versions(previous.id)[0].id !== previous.id)) {
      throw new WorkspaceError('Для обновления выберите последнюю пользовательскую версию.');
    }
    const previousJob = this.db.selectValue('SELECT id FROM intake WHERE id = ?', [digest]);
    if (previousJob) return this.intake(digest);
    const manifest = await inspectOriginal(bytes, format);
    const source = {
      id: 'local-' + digest, title: text(input.title, 160, 'название') || filename.slice(0, 160),
      publisher: text(input.publisher, 120, 'издатель') || 'Локальный источник',
      kind: previous?.kind ?? 'Файл пользователя', published: input.published, received: day(),
      filename, digest, version: (previous?.version ?? 0) + 1, previousId: previous?.id,
      coverage: 'Обработано страниц или фрагментов · ' + manifest.total + '. Содержание требует проверки.',
      local: true
    };
    putOriginal(this.blobs, digest, bytes);
    const timestamp = now();
    this.index.write("INSERT OR IGNORE INTO intake(id, source, state, created, updated, manifest) VALUES (?, ?, 'pending', ?, ?, ?)", [
      digest, JSON.stringify(source), timestamp, timestamp, JSON.stringify(manifest)
    ]);
    return this.intake(digest);
  }

  async begin(id, { takeover = false } = {}) {
    const initial = this.intake(id);
    if (initial.state === 'indexed') return { indexed: true, source: this.index.source(initial.source.id) };
    const manifest = initial.manifest ?? await inspectOriginal(this.original(id), initial.source.filename.split('.').pop().toLowerCase());
    return this.db.transaction(() => {
      const job = this.intake(id);
      if (job.state === 'indexed') return { indexed: true, source: this.index.source(job.source.id) };
      const last = this.db.selectObject('SELECT * FROM intake_attempts WHERE intakeId = ? ORDER BY attempt DESC LIMIT 1', [id]);
      if (last?.state === 'running') {
        if (!takeover && last.expires > this.clock()) {
          throw new WorkspaceError('Этот файл уже обрабатывается. Для восстановления откройте журнал импорта.', 409);
        }
        this.index.write('UPDATE intake_attempts SET state = ?, updated = ? WHERE token = ?', [
          last.expires <= this.clock() ? 'expired' : 'superseded', now(), last.token
        ]);
      }
      const token = randomUUID();
      const attempt = (last?.attempt ?? 0) + 1;
      this.index.write("INSERT INTO intake_attempts VALUES (?, ?, ?, ?, ?, ?, 'running', NULL)", [
        token, id, attempt, now(), now(), this.clock() + leaseDuration
      ]);
      this.index.write("UPDATE intake SET state = 'pending', updated = ?, error = NULL, manifest = ? WHERE id = ?", [
        now(), JSON.stringify(job.manifest ?? manifest), id
      ]);
      return { token, attempt, pages: job.pages, total: (job.manifest ?? manifest).total };
    });
  }

  active(id, token) {
    const attempt = this.db.selectObject('SELECT * FROM intake_attempts WHERE intakeId = ? AND token = ?', [id, token ?? '']);
    if (!attempt || attempt.state !== 'running' || attempt.expires <= this.clock()) {
      throw new WorkspaceError('Попытка больше не активна. Возобновите импорт из журнала.', 409);
    }
  }

  checkpoint(id, page, value, token) {
    return this.db.transaction(() => {
      this.active(id, token);
      const job = this.intake(id);
      if (!Number.isSafeInteger(page) || page < 1 || page > job.manifest.total || page > job.pages.length + 1) {
        throw new WorkspaceError('Нарушена последовательность страниц.');
      }
      const label = text(value.label, 150, 'локатор');
      const body = text(value.text, maxExtractedText, 'текст страницы');
      const method = value.method === 'ocr' ? 'ocr' : null;
      const digest = sha(body);
      if (job.manifest.pageDigests && job.manifest.pageDigests[page - 1] !== digest) {
        throw new WorkspaceError('Фрагмент не совпадает с извлечением из исходного файла.', 409);
      }
      const previous = job.pages.find(item => item.page === page);
      if (previous && (previous.text !== body || previous.label !== label || previous.method !== method)) {
        throw new WorkspaceError('Результат страницы уже зафиксирован.', 409);
      }
      const extractedLength = job.pages.reduce((total, item) => total + item.text.length, 0);
      if (!previous && extractedLength + body.length > maxExtractedText) {
        throw new WorkspaceError('В источнике слишком много текста.');
      }
      this.index.write('INSERT OR IGNORE INTO intake_pages(intakeId, page, label, text, method, digest) VALUES (?, ?, ?, ?, ?, ?)', [
        id, page, label, body, method, digest
      ]);
      this.index.write('UPDATE intake SET updated = ? WHERE id = ?', [now(), id]);
      this.index.write('UPDATE intake_attempts SET updated = ?, expires = ? WHERE token = ?', [
        now(), this.clock() + leaseDuration, token
      ]);
      return { page, digest };
    });
  }

  complete(id, expected, token) {
    return this.db.transaction(() => {
      this.active(id, token);
      const job = this.intake(id);
      if (expected !== job.manifest.total || job.pages.length !== job.manifest.total || !job.pages.some(page => page.text)) {
        throw new WorkspaceError('В архиве ещё нет всех страниц из проверенного оригинала.');
      }
      if (job.pages.some((page, i) => page.page !== i + 1 || (page.digest && sha(page.text) !== page.digest)
        || (job.manifest.pageDigests && sha(page.text) !== job.manifest.pageDigests[i]))) {
        throw new WorkspaceError('Сохранённые страницы не прошли сверку.');
      }
      const source = { ...job.source, pages: job.pages };
      if (!this.index.source(source.id)) {
        const parent = source.previousId;
        if (parent && this.index.versions(parent)[0]?.id !== parent) {
          throw new WorkspaceError('У исходной версии уже появился другой преемник.', 409);
        }
        this.index.insertSource(source);
      }
      this.index.write("UPDATE intake SET state = 'indexed', updated = ?, error = NULL WHERE id = ?", [now(), id]);
      this.index.write("UPDATE intake_attempts SET state = 'indexed', updated = ? WHERE token = ?", [now(), token]);
      return { source };
    });
  }

  fail(id, error, token) {
    const message = text(error, 600, 'ошибка');
    this.db.transaction(() => {
      this.active(id, token);
      this.index.write("UPDATE intake SET state = 'failed', updated = ?, error = ? WHERE id = ?", [now(), message, id]);
      this.index.write("UPDATE intake_attempts SET state = 'failed', updated = ?, error = ? WHERE token = ?", [now(), message, token]);
    });
  }
}
