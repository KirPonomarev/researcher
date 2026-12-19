// A correction belongs to its parent. A review that draws on several roots
// needs rechecking when *any* of its inputs is removed.
export function sensitivity(branches, excludedRoot = '') {
  return branches.map(({ id, refs }) => {
    const lost = refs.filter(ref => ref.roots.includes(excludedRoot));
    const retained = refs.filter(ref => !lost.includes(ref));
    const supports = list => list.filter(ref => ref.stance === 'supports');
    const withoutSupport = supports(refs).length > 0 && !supports(retained).length;
    return {
      id, removed: lost.map(ref => ref.key), affected: lost.length > 0, withoutSupport,
      remaining: retained.length, supports: supports(retained).length,
      uncertain: retained.some(ref => ref.status === 'unassessed'),
      roots: [...new Set(supports(retained).flatMap(ref => ref.roots))]
    };
  });
}

export function influentialRoots(branches) {
  const roots = new Map();
  for (const { refs } of branches) {
    for (const ref of refs) {
      for (const root of ref.roots) {
        if (!roots.has(root)) roots.set(root, new Set());
        roots.get(root).add(ref.title);
      }
    }
  }
  return [...roots].map(([root, titles]) => {
    const rows = sensitivity(branches, root);
    return { root, titles: [...titles], affected: rows.filter(r => r.affected).length,
      lostSupport: rows.filter(r => r.withoutSupport).length };
  });
}
