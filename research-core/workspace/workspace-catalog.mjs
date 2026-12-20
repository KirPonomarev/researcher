import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrateBibliography } from './study-migrations.mjs';
import { LocalWorkspace } from './local-workspace.mjs';
import { restoreBackup, validateBackup } from './workspace-backup.mjs';
import { day, text, WorkspaceError } from '../storage/primitives.mjs';

const validId = /^[a-z0-9][a-z0-9-]{0,71}$/;
const descriptorName = 'workspace.json';

function settings(input) {
  const title = text(input.title, 180, 'название');
  const question = text(input.question, 2000, 'вопрос');
  if (!title || !question) throw new WorkspaceError('Укажите название и исследовательский вопрос.');
  const list = (value, label) => {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 30) throw new WorkspaceError('Проверьте поле «' + label + '».');
    return value.map(item => text(item, 1000, label)).filter(Boolean);
  };
  return {
    title, question, scope: text(input.scope ?? '', 2000, 'область исследования'),
    protocol: list(input.protocol, 'протокол'), limitations: list(input.limitations, 'ограничения')
  };
}

function emptyCorpus(id, input) {
  return {
    case: { title: input.title, defaultQuery: '', leadEntity: '', snapshotDate: day(), description: input.scope || input.question },
    study: { id, ...input, snapshot: day() },
    sources: [], entities: [], relations: [], events: [], claims: []
  };
}

export class WorkspaceCatalog {
  #opened = new Map();
  constructor({ directory, seedDirectory, seedCorpus, seeds = seedCorpus ? [seedCorpus] : [], labels = new Map(), artifacts, router, ports, lookup }) {
    this.dependencies = { router, ports, lookup };
    this.root = join(directory, 'studies');
    this.seeds = new Map();
    for (const corpus of seeds) {
      const id = corpus.study.id;
      if (!validId.test(id) || this.seeds.has(id)) throw new WorkspaceError('Повтор или ошибка в идентификаторе исследования.');
      // Preserve the location used before multiple studies were supported.
      const storage = id === 'wolf-moose-evidence' ? seedDirectory ?? join(directory, 'wolf-study')
        : join(directory, 'seeded', id);
      this.seeds.set(id, { corpus, directory:storage, label:labels.get(id) });
    }
    this.artifacts = artifacts;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  descriptors() {
    const seed = Array.from(this.seeds, ([id, { corpus:{ study }, label }]) =>
      ({ id, title:study.title, label, question:study.question, seeded:true }));
    const others = readdirSync(this.root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validId.test(entry.name) && !this.seeds.has(entry.name))
      .flatMap(entry => {
        const path = join(this.root, entry.name, descriptorName);
        if (!existsSync(path)) return [];
        const { study } = JSON.parse(readFileSync(path, 'utf8'));
        return [{ id: entry.name, title: study.title, question: study.question, seeded: false }];
      });
    return [...seed, ...others.sort((left, right) => left.title.localeCompare(right.title, 'ru'))];
  }

  open(requested) {
    const id = requested || this.seeds.keys().next().value || this.descriptors()[0]?.id;
    if (!id || !validId.test(id)) throw new WorkspaceError('Исследование не найдено.', 404);
    if (this.#opened.has(id)) return this.#opened.get(id);
    const seed = this.seeds.get(id);
    const directory = seed?.directory ?? join(this.root, id);
    const path = join(directory, descriptorName);
    if (!seed && !existsSync(path)) throw new WorkspaceError('Исследование не найдено.', 404);
    const corpus = seed?.corpus ?? JSON.parse(readFileSync(path, 'utf8'));
    if (corpus.study.id !== id) throw new WorkspaceError('Опись относится к другому исследованию.', 409);
    const workspace = new LocalWorkspace({ directory, corpus, artifacts: this.artifacts, workspaceId: id, ...this.dependencies });
    this.#opened.set(id, workspace);
    return workspace;
  }

  create(input) {
    const id = 'study-' + randomUUID();
    const corpus = emptyCorpus(id, settings(input));
    this.#prepare(id, corpus);
    return { id, title: corpus.study.title, question: corpus.study.question };
  }

  restore(input) {
    const validated = validateBackup(input);
    const id = 'study-' + randomUUID();
    const { payload } = validated;
    const sourceStudy = settings(payload.study);
    const corpus = emptyCorpus(id, { ...sourceStudy, title: (sourceStudy.title + ' · восстановлено').slice(0, 180) });
    for (const key of ['hypotheses','sourceFacts']) {
      if (payload.study[key]) corpus.study[key] = structuredClone(payload.study[key]);
    }
    corpus.study.snapshot = payload.study.snapshot ?? corpus.study.snapshot;
    corpus.case.snapshotDate = payload.case?.snapshotDate ?? corpus.case.snapshotDate;
    for (const key of ['description','subtitle']) {
      if (typeof payload.case?.[key] === 'string') corpus.case[key] = payload.case[key].slice(0,2000);
    }
    corpus.case.defaultQuery = typeof payload.case?.defaultQuery === 'string' ? payload.case.defaultQuery.slice(0, 256) : '';
    corpus.case.leadEntity = typeof payload.case?.leadEntity === 'string' ? payload.case.leadEntity.slice(0, 100) : '';
    const counts = this.#prepare(id, corpus, validated);
    return { id, title: corpus.study.title, restoredFrom: payload.workspaceId, ...counts };
  }

  #prepare(id, corpus, backup) {
    const stage = mkdtempSync(join(this.root, '.staging-'));
    try {
      const workspace = new LocalWorkspace({ directory: stage, corpus, artifacts: this.artifacts, workspaceId: id });
      let counts;
      try {
        if (backup) {
          counts = restoreBackup(workspace, backup);
          migrateBibliography(workspace);
          if (!workspace.verify().ok) throw new WorkspaceError('Восстановленное дело не прошло проверку.');
        }
        writeFileSync(join(stage, descriptorName), JSON.stringify(corpus, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      } finally {
        workspace.close();
      }
      renameSync(stage, join(this.root, id));
      return counts;
    } catch (error) {
      rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }

  async tick() {
    for (const workspace of this.#opened.values()) {
      try {
        await workspace.lab.recoverLocal();
        await workspace.monitor.tick();
      } catch (error) {
        console.warn('Опрос завершился ошибкой ·', error.message);
      }
    }
  }

  close() {
    for (const workspace of this.#opened.values()) workspace.close();
    this.#opened.clear();
  }
}
