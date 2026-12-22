type Row = Record<string, unknown>;

const connected = new Map<string, { object: Row; data: Row[] }>();
export const resetConnectionsFixture = () => connected.clear();

export function connectionsFixture(path: string, method: string, body: Row) {
  if (path === '/fixtures/connections' && method === 'POST') {
    const { kind, id, name = null, status = null, data = [] } = body;
    connected.set(`${kind}/${id}`, { object: { kind, id, name, status }, data: data as Row[] });
    return { connected: true };
  }
  const [, kind, id] = path.match(/^connections\/([^/]+)\/([^/]+)$/) ?? [];
  if (!kind || !id || method !== 'GET') return;
  const key = decodeURIComponent(id);
  return (
    connected.get(`${kind}/${key}`) ?? {
      object: { kind, id: key, name: null, status: null },
      data: [],
    }
  );
}
