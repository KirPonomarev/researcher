export const sourceRelations = {
  cites: 'Цитирует',
  corrects: 'Исправляет',
  'derived-from': 'Использует данные или выводы',
  'same-dataset': 'Использует тот же набор данных'
};

export const independenceLabels = {
  documented: 'Связи набора данных зафиксированы',
  dependent: 'Зависимость от другого источника зафиксирована',
  unassessed: 'Независимость не установлена'
};

function compareId(a, b) {
  return a < b ? -1 : Number(a > b);
}

export function buildLineage(sources, links) {
  const byId = new Map(sources.map(source => [source.sourceId, source]));
  const parents = new Map(sources.map(source => [source.sourceId, source.sourceId]));
  const dependencies = new Map();
  const corrections = new Set(links.filter(link => link.relation === 'corrects').map(link => link.sourceId));
  const shared = new Set();
  const byWork = new Map();
  const byDataset = new Map();

  function representative(id) {
    let root = id;
    while (parents.get(root) !== root) root = parents.get(root);
    while (id !== root) {
      const parent = parents.get(id);
      parents.set(id, root);
      id = parent;
    }
    return root;
  }

  function unite(left, right) {
    const a = representative(left);
    const b = representative(right);
    if (a !== b) {
      const [first, second] = [a, b].sort(compareId);
      parents.set(second, first);
    }
  }

  function groupBy(source, values, field) {
    const key = source[field];
    if (!key) return;
    if (values.has(key)) unite(source.sourceId, values.get(key));
    else values.set(key, source.sourceId);
  }

  for (const source of sources) {
    groupBy(source, byWork, 'doi');
    groupBy(source, byDataset, 'datasetKey');
    if (byId.has(source.previousId)) unite(source.sourceId, source.previousId);
  }
  for (const { sourceId, targetId, relation } of links) {
    if (!byId.has(sourceId) || !byId.has(targetId)) continue;
    if (relation === 'corrects' || relation === 'same-dataset') unite(sourceId, targetId);
    if (relation === 'same-dataset') {
      shared.add(sourceId);
      shared.add(targetId);
    }
  }

  const families = new Map();
  for (const source of sources) {
    const root = representative(source.sourceId);
    if (!families.has(root)) families.set(root, { sources: [], parents: new Set() });
    families.get(root).sources.push(source);
  }
  for (const { sourceId, targetId, relation } of links) {
    if (relation !== 'derived-from' || !byId.has(sourceId) || !byId.has(targetId)) continue;
    const origin = representative(sourceId);
    const target = representative(targetId);
    if (origin === target) continue;
    families.get(origin).parents.add(target);
    dependencies.set(sourceId, true);
  }

  function rootsFor(id, visiting = new Set()) {
    const family = families.get(id);
    if (family.roots) return family.roots;
    if (visiting.has(id)) throw new Error('В источниках обнаружена циклическая зависимость данных.');
    if (family.parents.size) {
      visiting.add(id);
      const roots = [...family.parents].flatMap(parent => rootsFor(parent, visiting));
      visiting.delete(id);
      family.roots = [...new Set(roots)].sort(compareId);
    } else {
      const works = [...family.sources].sort((a, b) => {
        const secondary = source => Boolean(source.previousId || corrections.has(source.sourceId));
        return Number(secondary(a)) - Number(secondary(b)) || compareId(a.sourceId, b.sourceId);
      });
      const dataset = family.sources.map(source => source.datasetKey).filter(Boolean).sort(compareId)[0];
      if (dataset) family.roots = ['dataset:' + dataset];
      else if (works[0].doi) family.roots = ['doi:' + works[0].doi];
      else family.roots = ['source:' + works[0].sourceId];
    }
    return family.roots;
  }

  return sources.map(source => {
    const id = representative(source.sourceId);
    const family = families.get(id);
    const lineageRoots = rootsFor(id);
    const dependent = Boolean(source.previousId || corrections.has(source.sourceId)
      || dependencies.has(source.sourceId) || family.parents.size);
    const documented = family.sources.some(entry => entry.datasetKey || shared.has(entry.sourceId));
    const lineageGroup = lineageRoots.length === 1 ? lineageRoots[0] : 'derived:' + lineageRoots.join(' | ');
    return {
      ...source, lineageGroup, independenceGroup: lineageGroup, lineageRoots,
      lineageStatus: dependent ? 'dependent' : documented ? 'documented' : 'unassessed'
    };
  });
}
