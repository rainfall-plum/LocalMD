import { imageReadPath } from '../src/image-refs'
import type { DraftKind } from '../src/contracts'
export type Mode = 'wysiwyg' | 'ir' | 'sv'
export type Access = 'read' | 'edit'
export type Root = { id: string; path: string; access: Access; online: boolean; folderId?: string }
export type Entry = { userReadOnly?:boolean; userReadOnlyRevision?:number; generatedIndex?: true; generatedFolderId?:string; generatedIndexIssue?:string|null; docId: string; rootId: string; path: string; mtimeNs: string; size: number; access: Access }
export type Catalog = { roots: Root[]; docs: Entry[]; folders?: {rootId:string;path:string;folderId?:string}[]; pathConflicts?: {rootId:string;paths:string[]}[] }
export type Draft = { branch: string; text: string; baseText: string; baseRev: string; editSeq: number; updatedAt: number; kind?:DraftKind }
export type Snapshot = { userReadOnly?:boolean; userReadOnlyRevision?:number; text: string; baseRev: string; access: Access; drafts: Draft[]; format?: { bom: boolean; eol: string; finalNewline: boolean }; warning?: string; truncated?: true }
export type Lease = { token: string; epoch: number }
export type Version = { version: string; time: number; size: number }
export type Session = {
  csrf: string
  instanceId: string
  policy: { recursive: boolean; extensions: string[]; excludedFiles: number; excludedDirs: number; history: { maxVersions: number; maxDays: number; maxTotalMiB: number } }
  ui: { mode: Mode; maxFileMiB: number; documentLinks: boolean }
  save: { mode: 'manual' | 'auto'; idleMs: number; draftDelayMs: number; draftMaxWaitMs: number }
  lease: { heartbeatSeconds: number; ttlSeconds: number }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = '') { super(message) }
}

let csrf = ''
async function request(url: string, method: string, body?: unknown, token?: string, keepalive = false, etag?: string, signal?: AbortSignal) {
  const headers = new Headers()
  if (etag) headers.set('If-None-Match', etag)
  if (csrf && method !== 'GET') headers.set('x-csrf-token', csrf)
  if (token) headers.set('x-lease-token', token)
  const binary = body instanceof Blob
  if (body !== undefined) headers.set('content-type', binary ? 'application/octet-stream' : 'application/json')
  const response = await fetch('/api' + url, {
    method, headers, signal, cache: 'no-store', keepalive,
    body: binary ? body : JSON.stringify(body),
  })
  if (!response.ok && !(etag && response.status === 304)) {
    const problem = await response.json().catch(() => null)
    throw new ApiError(response.status, problem?.message || '请求失败（' + response.status + '）', problem?.code)
  }
  return response
}

export async function api<T>(url: string, method = 'GET', body?: unknown, keepalive = false, signal?: AbortSignal): Promise<T> {
  const result = await request(url, method, body, undefined, keepalive, undefined, signal)
  return result.json()
}

// The launch ticket is one-shot. Strip it from history immediately, but keep it
// in this page's memory until the server answers (never persist it to storage).
let pendingLaunchTicket = '', launchAttempted = false
// Do not replace the live page's CSRF on an authority probe. A previous
// editor belongs to its original session/instance until a safe reload.
export function probeSession(signal?:AbortSignal){
  return api<Session>('/session','POST',{ticket:'',resumeOnly:true},false,signal)
}
export async function startSession() {
  const incoming = location.hash.slice(1)
  if (incoming) {
    pendingLaunchTicket = incoming
    launchAttempted = false
    history.replaceState(history.state, '', location.pathname + location.search)
  }
  const accepted = (session: Session) => {
    pendingLaunchTicket = ''
    launchAttempted = false
    csrf = session.csrf
    return session
  }
  if (pendingLaunchTicket && launchAttempted) {
    // The response may have been lost after Chrome accepted its cookie.
    try { return accepted(await probeSession()) }
    catch (error) { if (!(error instanceof ApiError && error.status === 401)) throw error }
  }
  const ticket = pendingLaunchTicket
  if (ticket) launchAttempted = true
  try { return accepted(await api<Session>('/session', 'POST', { ticket })) }
  catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 &&
        error.status !== 408 && error.status !== 429) {
      pendingLaunchTicket = ''
      launchAttempted = false
    }
    // Expired/spent legacy launch URLs no longer prevent a legitimate
    // same-origin localhost startup. Explicit stale tickets are still
    // rejected by the server, then discarded before a normal bootstrap.
    if (ticket && error instanceof ApiError && error.status === 401 && error.code === 'EXPIRED')
      return accepted(await api<Session>('/session', 'POST', { ticket: '' }))
    throw error
  }
}

// Validators belong only to the exact snapshot received from the server, not
// derived conflict/save baselines. WeakMap also drops them when a tab closes.
const validators = new WeakMap<Snapshot, string>()
export async function readSnapshot(url: string, prior?: Snapshot): Promise<Snapshot> {
  const response = await request(url, 'GET', undefined, undefined, false, prior && validators.get(prior))
  if (response.status === 304 && prior) return prior
  const value: Snapshot = await response.json()
  const etag = response.headers.get('etag')
  if (etag) validators.set(value, etag)
  return value
}

export const docPath = (id: string) => '/docs/' + encodeURIComponent(id)
export const image = async (id: string, src: string) =>
  (await request(docPath(id) + '/images?path=' + encodeURIComponent(src), 'GET')).blob()
export async function archivedImage(id: string, src: string) {
  // Unlike the renderer, the gallery starts with raw Markdown destinations.
  // Preserve authored %HH escapes; a literal '%' is part of the filename.
  const resource = imageReadPath(src)
  const response = await request(docPath(id) + '/images?path=' + encodeURIComponent(resource), 'GET')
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
  if (error instanceof ApiError && error.status === 401) return '会话已失效，请保留未保存内容后重新连接。'
  return error instanceof Error ? error.message : String(error)
}
