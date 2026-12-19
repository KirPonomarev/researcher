import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalWorkspace } from './local-workspace.mjs';
import { restoreBackup, validateBackup } from './workspace-backup.mjs';
import { day, text, WorkspaceError } from './workspace-primitives.mjs';

const validId = /^[a-z0-9][a-z0-9-]{0,71}$/;
const descriptorName = 'workspace.json';
const seedId = 'wolf-moose-evidence';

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
  constructor({ directory, seedDirectory = join(directory, 'wolf-study'), seedCorpus, artifacts, router, ports, lookup }) {
    this.dependencies = { router, ports, lookup };
    this.root = join(directory, 'studies');
    this.seedDirectory = seedDirectory;
    this.seedCorpus = seedCorpus;
    this.artifacts = artifacts;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  descriptors() {
    const seed = this.seedCorpus ? [{ id: seedId, title: this.seedCorpus.study.title, question: this.seedCorpus.study.question, seeded: true }] : [];
    const others = readdirSync(this.root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validId.test(entry.name) && entry.name !== seedId)
      .flatMap(entry => {
        const path = join(this.root, entry.name, descriptorName);
        if (!existsSync(path)) return [];
        const { study } = JSON.parse(readFileSync(path, 'utf8'));
        return [{ id: entry.name, title: study.title, question: study.question, seeded: false }];
      });
    return [...seed, ...others.sort((left, right) => left.title.localeCompare(right.title, 'ru'))];
  }

  open(requested) {
    const id = requested || (this.seedCorpus ? seedId : this.descriptors()[0]?.id);
    if (!id || !validId.test(id)) throw new WorkspaceError('Исследование не найдено.', 404);
    if (this.#opened.has(id)) return this.#opened.get(id);
    const seed = id === seedId && this.seedCorpus;
    const directory = seed ? this.seedDirectory : join(this.root, id);
    const path = join(directory, descriptorName);
    if (!seed && !existsSync(path)) throw new WorkspaceError('Исследование не найдено.', 404);
    const corpus = seed ? this.seedCorpus : JSON.parse(readFileSync(path, 'utf8'));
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
          workspace.correctSeedSite();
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
