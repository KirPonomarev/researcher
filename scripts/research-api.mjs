import { WorkspaceError } from '../research-core/storage/primitives.mjs';
import { backupLimit, exportBackup } from '../research-core/workspace/workspace-backup.mjs';
import { fixturePorts, offlinePorts } from '../research-core/ports.mjs';
import { executeCheck, getCheck, submitCheck } from '../research-core/checks.mjs';

async function input(request, maxBytes = 14_500_000) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new WorkspaceError('Требуется JSON.', 415);
  }
  if (Number(request.headers['content-length']) > maxBytes) throw new WorkspaceError('Слишком большой запрос.', 413);
  let length = 0;
  const fragments = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new WorkspaceError('Слишком большой запрос.', 413);
    fragments.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(fragments).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw new WorkspaceError('Некорректный JSON.');
  }
}

function json(response, value, status = 200) {
  response.writeHead(status, {
    'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }).end(JSON.stringify(value));
}

async function checkApi(catalog, request, response, url, origin) {
  try {
    if (request.headers.origin && request.headers.origin !== origin) {
      throw new WorkspaceError('Запрос из другого приложения отклонён.', 403);
    }
    const match = url.pathname.match(/^\/api\/v1\/checks(?:\/([\w-]+)(\/run)?)?$/);
    const claims = url.pathname === '/api/v1/claims' && request.method === 'GET';
    const candidates = url.pathname === '/api/v1/candidates' && request.method === 'GET';
    const [, id, execute] = match ?? [];
    const submit = match && !id && request.method === 'POST';
    const read = id && !execute && request.method === 'GET';
    const run = execute && request.method === 'POST';
    if (!claims && !candidates && !submit && !read && !run) throw new WorkspaceError('Действие не найдено.', 404);
    const workspaceId = url.searchParams.get('workspace');
    if (!workspaceId) throw new WorkspaceError('Укажите идентификатор дела.');
    const workspace = catalog.open(workspaceId);
    if (claims) {
      const items = workspace.study.claims().map(({ id, question, statement, revision }) => (
        { id, question, statement, revision }
      ));
      return json(response, { version: 1, workspaceId, claims: items });
    }
    if (candidates) {
      return json(response, { version: 1, workspaceId, ...workspace.monitor.changes(url.searchParams.get('after') ?? '0') });
    }
    if (read) return json(response, getCheck(workspace, id));
    const body = await input(request, 4096);
    if (submit) {
      const created = submitCheck(workspace, body);
      return json(response, created, ['pending', 'running'].includes(created.state) ? 202 : 200);
    }
    const result = await executeCheck(workspace, id);
    return json(response, result, result.state === 'running' ? 202 : 200);
  } catch (error) {
    if (error instanceof WorkspaceError) return json(response, { error: error.message }, error.status);
    console.error('Ошибка API проверки ·', error.message);
    return json(response, { error: 'Ошибка локального контура проверки.' }, 500);
  }
}

export async function researchApi(catalog, request, response, url, origin, newsroom) {
  if (url.pathname === '/api/v1/desk' && newsroom) {
    try {
      if ((request.headers.origin && request.headers.origin !== origin) ||
        (request.headers['sec-fetch-site'] && !['same-origin','none'].includes(request.headers['sec-fetch-site']))) {
        throw new WorkspaceError('Запрос из другого приложения отклонён.', 403);
      }
      if (request.method === 'GET') {
        const desk = newsroom();
        if (url.searchParams.get('since') === String(desk.queue.revision())) {
          response.writeHead(204, { 'Cache-Control':'no-store' }).end();
          return;
        }
        return json(response, desk.status());
      }
      if (request.method !== 'POST') throw new WorkspaceError('Метод недоступен.', 405);
      if (request.headers.origin !== origin) throw new WorkspaceError('Укажите локальный источник запроса.', 403);
      const body = await input(request, 8192);
      const desk = newsroom();
      const result = await desk.command(body);
      if (body.action !== 'plan') await desk.tick();
      return json(response, result);
    } catch (error) {
      if (error instanceof WorkspaceError) return json(response, { error: error.message }, error.status);
      return json(response, { error: 'Ошибка локального пульта.' }, 500);
    }
  }
  if (url.pathname.startsWith('/api/v1/')) return checkApi(catalog, request, response, url, origin);
  const match = url.pathname.match(/^\/api\/(\w+)(?:\/([\w-]+))?(?:\/(\w+))?$/);
  if (!match) {
    json(response, { error: 'Действие не найдено.' }, 404);
    return;
  }
  const [, resource, id, action] = match;
  const asOf = url.searchParams.get('asOf') ?? '';
  try {
    if (request.method === 'GET' && resource === 'workspaces' && !id) return json(response, catalog.descriptors());
    if (request.method === 'POST' && request.headers.origin && request.headers.origin !== origin) {
      throw new WorkspaceError('Запрос из другого приложения отклонён.', 403);
    }
    if (request.method === 'POST' && resource === 'workspaces' && !id) {
      return json(response, catalog.create(await input(request)), 201);
    }
    if (request.method === 'POST' && resource === 'restore' && !id) {
      const body = await input(request, backupLimit);
      return json(response, catalog.restore(body.backup ?? body), 201);
    }
    if (request.method === 'GET' && resource === 'ports' && !id) return json(response, (catalog.dependencies?.ports ?? offlinePorts).status());
    if (request.method === 'GET' && resource === 'workspace' && !id) {
      try {
        return json(response, catalog.open(url.searchParams.get('workspace')).bundle());
      } catch (error) {
        if (error.status !== 404) throw error;
        return json(response, { localWorkspace: true, welcome: true, workspaces: catalog.descriptors() });
      }
    }
    const workspace = catalog.open(url.searchParams.get('workspace'));
    if (request.method === 'GET') {
      if (resource === 'lab' && !id) return json(response, workspace.lab.summary());
      if (resource === 'runs' && id && !action) return json(response, workspace.lab.store.read(id));
      if (resource === 'monitor' && !id) return json(response, workspace.monitor.summary());
      if (resource === 'claims' && !id) return json(response, workspace.study.claims({ asOf }));
      if (resource === 'coverage' && !id) return json(response, { ...workspace.archiveSummary(), ports: workspace.bridge.ports.status() });
      if (resource === 'verify' && !id) return json(response, workspace.verify());
      if (resource === 'backup' && !id) return json(response, exportBackup(workspace));
      if (resource === 'intake' && id && !action) return json(response, workspace.intake(id));
      if (resource === 'reports' && id && !action) return json(response, workspace.report(id));
      if (resource === 'original' && id && !action) {
        const bytes = workspace.original(id);
        const pdf = bytes.subarray(0, 5).toString() === '%PDF-';
        response.writeHead(200, {
          'Content-Type': pdf ? 'application/pdf' : 'application/octet-stream',
          'Content-Disposition': pdf ? 'inline' : 'attachment',
          'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'
        }).end(bytes);
        return;
      }
    }
    if (request.method === 'POST') {
      const payload = await input(request);
      if (resource === 'protocol' && id && !action) return json(response, workspace.lab.savePlan(id, payload));
      if (resource === 'runs' && !id) {
        const runId = workspace.lab.prepare(payload);
        return json(response, await workspace.lab.execute(runId), 201);
      }
      if (resource === 'runs' && action === 'resume') return json(response, await workspace.lab.execute(id));
      if (resource === 'runs' && action === 'replay') return json(response, await workspace.lab.replay(id));
      if (resource === 'runs' && action === 'accept') return json(response, workspace.lab.accept(id, payload));
      if (resource === 'discover' && !id) return json(response, await workspace.monitor.search(payload));
      if (resource === 'screen' && id && !action) return json(response, workspace.monitor.screen(id, payload));
      if (resource === 'watches' && !id) {
        workspace.monitor.subscribe(payload);
        await workspace.monitor.tick();
        return json(response, workspace.monitor.summary(), 201);
      }
      if (resource === 'watches' && action === 'pause') return json(response, workspace.monitor.pause(id));
      if (resource === 'search' && !id) return json(response, workspace.recordSearch(payload));
      if (resource === 'intake' && !id) return json(response, await workspace.startIntake(payload));
      if (resource === 'intake' && id && action === 'begin') {
        return json(response, await workspace.begin(id, { takeover: payload.takeover === true }));
      }
      if (resource === 'intake' && id && action === 'page') {
        return json(response, workspace.checkpoint(id, payload.page, payload, payload.token));
      }
      if (resource === 'intake' && id && action === 'complete') return json(response, workspace.complete(id, payload.total, payload.token));
      if (resource === 'intake' && id && action === 'fail') {
        workspace.fail(id, payload.error, payload.token);
        return json(response, { ok: true });
      }
      if (resource === 'claims' && !id) return json(response, workspace.study.createClaim(payload), 201);
      if (resource === 'claims' && id && action === 'derive') return json(response, workspace.lab.derive(id,payload),201);
      if (resource === 'actions' && !id) return json(response, workspace.study.logAction(payload), 201);
      if (resource === 'lineage' && !id) return json(response, workspace.study.linkSource(payload), 201);
      if (resource === 'bibliography' && id && !action) return json(response, workspace.study.setBibliography(id, payload));
      if (resource === 'ports' && id && action === 'poll') return json(response, await workspace.bridge.poll(id,payload));
      if (resource === 'ports' && id && action === 'preview') {
        return json(response, workspace.recordPreview(await fixturePorts.run(id, {
          workspaceId: workspace.workspaceId, question: payload.question ?? workspace.corpus.study.question,
          sourceIds: payload.sourceIds ?? [], cursor: payload.cursor, maxItems: payload.maxItems
        })));
      }
      if (resource === 'claims' && id && action === 'review') {
        return json(response, workspace.review(id, payload));
      }
      if (resource === 'reports' && !id) return json(response, workspace.publish(payload.asOf));
    }
    json(response, { error: 'Действие не найдено.' }, 404);
  } catch (error) {
    json(response, { error: error.message }, error.status ?? 400);
  }
}
