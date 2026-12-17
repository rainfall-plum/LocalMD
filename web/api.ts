export type Mode = 'wysiwyg' | 'ir' | 'sv'
export type Access = 'read' | 'edit'
export type Root = { id: string; path: string; access: Access; online: boolean }
export type Entry = { docId: string; rootId: string; path: string; mtimeNs: string; size: number; access: Access }
export type Catalog = { roots: Root[]; docs: Entry[] }
export type Draft = { branch: string; text: string; baseText: string; baseRev: string; editSeq: number; updatedAt: number }
export type Snapshot = { text: string; baseRev: string; access: Access; drafts: Draft[]; format?: { bom: boolean; eol: string; finalNewline: boolean }; warning?: string }
export type Lease = { token: string; epoch: number }
export type Version = { version: string; time: number; size: number }
export type Session = {
  csrf: string
  ui: { mode: Mode; maxFileMiB: number }
  save: { mode: 'manual' | 'auto'; idleMs: number; draftDelayMs: number; draftMaxWaitMs: number }
  lease: { heartbeatSeconds: number; ttlSeconds: number }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = '') { super(message) }
}

let csrf = ''
async function request(url: string, method: string, body?: unknown, token?: string, keepalive = false) {
  const headers = new Headers()
  if (csrf && method !== 'GET') headers.set('x-csrf-token', csrf)
  if (token) headers.set('x-lease-token', token)
  const binary = body instanceof Blob
  if (body !== undefined) headers.set('content-type', binary ? 'application/octet-stream' : 'application/json')
  const response = await fetch('/api' + url, {
    method, headers, cache: 'no-store', keepalive,
    body: binary ? body : JSON.stringify(body),
  })
  if (!response.ok) {
    const problem = await response.json().catch(() => null)
    throw new ApiError(response.status, problem?.message || '请求失败（' + response.status + '）', problem?.code)
  }
  return response
}

export async function api<T>(url: string, method = 'GET', body?: unknown, keepalive = false): Promise<T> {
  const result = await request(url, method, body, undefined, keepalive)
  return result.json()
}

export async function startSession() {
  const ticket = location.hash.slice(1)
  if (ticket) history.replaceState(null, '', location.pathname)
  const session = await api<Session>('/session', 'POST', { ticket })
  csrf = session.csrf
  return session
}

export const docPath = (id: string) => '/docs/' + encodeURIComponent(id)
export const image = async (id: string, src: string) =>
  (await request(docPath(id) + '/images?path=' + encodeURIComponent(src), 'GET')).blob()
export async function archivedImage(id: string, src: string) {
  const response = await request(docPath(id) + '/images?path=' + encodeURIComponent(src), 'GET')
  const target = response.headers.get('x-localmd-asset')
  return { blob: await response.blob(), managed: target ? decodeURIComponent(target) : undefined }
}
export const diagram = async (docId: string, source: string) =>
  (await request('/plantuml', 'POST', { docId, source })).blob()
export const upload = async (id: string, token: string, file: File): Promise<string> =>
  (await (await request(docPath(id) + '/images', 'POST', file, token)).json()).path

export const nameOf = (file: Entry) => file.path.split(/[\\/]/).pop() || file.path
export const fullPath = (file: Entry) => file.rootId + '/' + file.path.replaceAll('\\', '/')
export function timestamp(ns: string) { return Number(BigInt(ns) / 1000000n) }
export function dateTime(time: number) {
  return new Date(time).toLocaleString('zh-CN', { hour12: false })
}
export function clock(time: number) {
  return new Date(time).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
}
export function sizeOf(bytes: number) {
  return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KB' : bytes + ' B'
}
export function message(error: unknown) {
  if (error instanceof TypeError && error.message === 'Failed to fetch') return '连接已中断，请检查本机服务。'
  if (error instanceof ApiError && error.status === 401) return '会话已失效，请通过启动脚本重新打开。'
  return error instanceof Error ? error.message : String(error)
}
