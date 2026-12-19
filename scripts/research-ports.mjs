import { WorkspaceError, sha, text } from './workspace-primitives.mjs';

/**
 * Research ports return proposals. The workspace owns review, evidence, and publication.
 * @typedef {{
 *   run(request: ResearchRequest): Promise<{items: Proposal[], cursor?: string}>
 * }} ResearchAdapter
 * @typedef {{workspaceId:string, question:string, sourceIds:string[], maxItems:number, cursor?:string}} ResearchRequest
 * @typedef {{kind:'finding'|'document'|'channel-post', externalId:string, title:string, summary:string, url?:string}} Proposal
 */
const definitions = Object.freeze({
  'llm-review': { title: 'Внутренний LLM', stage: 'Предложить вопросы и связи между загруженными источниками', scope: 'Избранные выдержки и идентификаторы источников' },
  'vps-research': { title: 'Исполнитель исследований на VPS', stage: 'Вернуть результат задания и контрольную точку', scope: 'Явно переданный пакет дела' },
  'telegram-discovery': { title: 'Агент мониторинга Telegram', stage: 'Предложить материалы публичных каналов к проверке', scope: 'Разрешённый список публичных источников и сохранённая позиция' }
});

export class ResearchPorts {
  #adapters;
  constructor(adapters = {}, { fixture = false } = {}) {
    this.#adapters = new Map(Object.entries(adapters));
    this.fixture = fixture;
    for (const [id, adapter] of this.#adapters) {
      if (!Object.hasOwn(definitions, id) || typeof adapter?.run !== 'function') {
        throw new Error('Порт не зарегистрирован или нарушает контракт.');
      }
    }
  }

  status() {
    return Object.entries(definitions).map(([id, definition]) => ({
      id, ...definition,
      enabled: this.#adapters.has(id) && !this.fixture,
      mode: this.#adapters.has(id) ? (this.fixture ? 'fixture' : 'configured') : 'offline'
    }));
  }

  async run(id, input) {
    const adapter = this.#adapters.get(id);
    if (!adapter) throw new WorkspaceError('Внешний адаптер выключен.', 409);
    const workspaceId = text(input.workspaceId, 72, 'дело');
    const question = text(input.question, 2000, 'вопрос');
    const maxItems = input.maxItems ?? 5;
    if (!workspaceId || !question || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 20
      || !Array.isArray(input.sourceIds) || input.sourceIds.length > 30) {
      throw new WorkspaceError('Задание выходит за границы контракта порта.');
    }
    const sourceIds = input.sourceIds.map(id => text(id, 100, 'источник'));
    const cursor = input.cursor == null ? undefined : text(input.cursor, 240, 'позиция');
    const request = { workspaceId, question, sourceIds, maxItems, cursor };
    const requestId = sha(JSON.stringify({ port: id, ...request }));
    const response = await adapter.run(request);
    if (!Array.isArray(response?.items) || response.items.length > maxItems) throw new Error('Порт вернул некорректный пакет.');
    const seen = new Set();
    const items = response.items.map(item => {
      if (!['finding', 'document', 'channel-post'].includes(item.kind)) throw new Error('Неизвестный тип предложения.');
      const externalId = text(item.externalId, 200, 'ID материала');
      if (!externalId || seen.has(externalId)) throw new Error('Пакет содержит дубликат материала.');
      seen.add(externalId);
      const url = item.url == null ? undefined : text(item.url, 2000, 'адрес');
      if (url && !/^https:\/\//.test(url)) throw new Error('Некорректный адрес предложения.');
      const title = text(item.title, 220, 'заголовок');
      const summary = text(item.summary, 3000, 'пояснение');
      if (!title || !summary) throw new Error('Пустое предложение.');
      return { kind: item.kind, externalId, title, summary, url, status: 'candidate' };
    });
    return { port: id, requestId, status: 'review-required', items, cursor: response.cursor == null ? null : text(response.cursor, 240, 'позиция') };
  }
}

export const offlinePorts = new ResearchPorts();

const fixtureTitles = {
  'llm-review': ['finding', 'Уточнить критерий независимости публикаций'],
  'vps-research': ['document', 'Пакет результатов проверки архива'],
  'telegram-discovery': ['channel-post', 'Контрольная запись из вымышленного публичного канала']
};

export const fixturePorts = new ResearchPorts(Object.fromEntries(
  Object.entries(fixtureTitles).map(([id, [kind, title]]) => [id, {
    async run({ cursor }) {
      if (cursor === 'fixture/1') return { items: [], cursor };
      return { items: [{ kind, externalId: id + '/fixture/1', title, summary: 'Синтетическое предложение для проверки формата. Требует решения редактора.' }], cursor: 'fixture/1' };
    }
  }])
), { fixture: true });
