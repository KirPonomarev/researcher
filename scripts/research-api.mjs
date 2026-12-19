import { WorkspaceError } from './local-workspace.mjs';

async function input(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new WorkspaceError('Требуется JSON.', 415);
  }
  const maxBytes = 14_500_000;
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

export async function researchApi(workspace, request, response, url, origin) {
  const match = url.pathname.match(/^\/api\/(\w+)(?:\/([\w-]+))?(?:\/(\w+))?$/);
  if (!match) {
    json(response, { error: 'Действие не найдено.' }, 404);
    return;
  }
  const [, resource, id, action] = match;
  const asOf = url.searchParams.get('asOf') ?? '';
  try {
    if (request.method === 'GET') {
      if (resource === 'workspace' && !id) return json(response, workspace.bundle());
      if (resource === 'claims' && !id) return json(response, workspace.study.claims({ asOf }));
      if (resource === 'coverage' && !id) return json(response, workspace.archiveSummary());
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
      if (request.headers.origin && request.headers.origin !== origin) {
        throw new WorkspaceError('Запрос из другого приложения отклонён.', 403);
      }
      const payload = await input(request);
      if (resource === 'search' && !id) return json(response, workspace.recordSearch(payload));
      if (resource === 'intake' && !id) return json(response, workspace.startIntake(payload));
      if (resource === 'intake' && id && action === 'page') {
        return json(response, workspace.checkpoint(id, payload.page, payload));
      }
      if (resource === 'intake' && id && action === 'complete') return json(response, workspace.complete(id, payload.total));
      if (resource === 'intake' && id && action === 'fail') {
        workspace.fail(id, payload.error);
        return json(response, { ok: true });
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
