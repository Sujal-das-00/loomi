async function send<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await fetch(path, { method, body: JSON.stringify(body) });
  return res.json();
}
const act = (path: string, body: unknown) => send(path, body);
async function ask(path: string, { data }: { data?: unknown } = {}) {
  return fetch(path, { method: data ? 'POST' : 'GET', body: JSON.stringify(data) });
}

export const addUser = (name: string) => send('/api/users', { name });
export const addByAct = (name: string) => act('/api/users', { name });
export const addByAsk = (name: string) => ask('/api/users', { data: name });
export const readLogs = () => send('/api/admin/logs');
export const askLogs = () => ask('/api/admin/logs');
export const patchLogs = () => send('/api/admin/logs', {}, 'PATCH');
