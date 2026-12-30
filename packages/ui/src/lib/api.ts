import type { CodeGraph, FlowGraph, GitInfo, Review } from '@loomi/analyzer/schema';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new Error('The local server is not responding. Is `loomi` still running in your terminal?');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? `Request failed (${response.status})`);
  return body as T;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  folders: { name: string; isProject: boolean }[];
}

export const api = {
  graph: () => request<CodeGraph>('/api/graph'),
  scan: (path?: string) =>
    request<CodeGraph>('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    }),
  git: () => request<GitInfo>('/api/git'),
  review: (base: string) =>
    request<{ graph: CodeGraph; review: Review }>('/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base }),
    }),
  open: (file: string, line: number) =>
    request<{ ok: true }>('/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, line }),
    }),
  flow: (id: string) => request<FlowGraph>(`/api/flow?id=${encodeURIComponent(id)}`),
  source: (file: string) => request<{ text: string }>(`/api/source?file=${encodeURIComponent(file)}`).then((r) => r.text),
  browse: (path?: string) => request<FolderListing>(`/api/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),
};
