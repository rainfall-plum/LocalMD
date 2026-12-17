import Vditor from 'vditor'
import DOMPurify from 'dompurify'
import type { Mode } from './Editor'

type State = { mode: Mode; readOnly: boolean; value?: string }
type Reply = string | Blob
type LuteMethods = Record<string, (html: string, ...args: unknown[]) => string>
const bridge = window as Window & typeof globalThis & {
  localLute?: (lute: LuteMethods) => LuteMethods
  localDiagram?: (root: HTMLElement) => void
}
const guard = document.getElementById('guard')!
const root = document.getElementById('editor')!
let channel: MessagePort
let editor: Vditor | undefined
let source = ''
let mode: Mode = 'wysiwyg'
let blocked = false
let readOnly = true
let composing = false
let loading = false
let epoch = 0
let serial = 0
let tableLayout: { original: string; aligned: string }[] = []
let latestState: State | undefined
const pending = new Map<number, {resolve:(value: Reply) => void; reject:(error:Error) => void}>()
const urls = new Map<string, Promise<string>>()
const report = (e: unknown) => channel.postMessage({type:'error', message: e instanceof Error ? e.message : String(e)})
function request(kind: 'image' | 'diagram' | 'upload', input: string | File): Promise<Reply> {
  const id = ++serial
  channel.postMessage({type:'resource', id, kind, input})
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject})
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error('资源请求超时'))
    }, 45000)
  })
}
function resource(kind: 'image' | 'diagram', input: string) {
  const key = kind + ':' + input
  let result = urls.get(key)
  if (!result) {
    result = request(kind, input).then(blob => {
      if (!(blob instanceof Blob) || !/^image\/(png|gif|jpeg|webp)$/i.test(blob.type)) throw new Error('图像格式无效')
      return URL.createObjectURL(blob)
    })
    urls.set(key, result)
    result.catch(() => urls.delete(key))
  }
  return result
}

// Keep original image references in an inert attribute while the sandbox displays blob URLs.
function restore(markup: string) {
  if (!markup.includes('data-lmd-src')) return markup
  const t = document.createElement('template')
  t.innerHTML = markup
  for (const img of t.content.querySelectorAll('img[data-lmd-src]')) {
    img.setAttribute('src', img.getAttribute('data-lmd-src')!)
    img.removeAttribute('data-lmd-src')
  }
  return t.innerHTML
}
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.nodeName === 'IMG') {
    const src = node.getAttribute('src')
    node.removeAttribute('src')
    node.removeAttribute('data-lmd-src')
    if (src) node.setAttribute('data-lmd-src', src)
  }
  if (node.nodeName === 'INPUT') {
    node.setAttribute('type', 'checkbox')
    node.removeAttribute('name')
  }
})
function clean(markup: string) {
  const safe = DOMPurify.sanitize(markup, {
    ALLOWED_TAGS: ['a','p','div','span','h1','h2','h3','h4','h5','h6','ul','ol','li','hr','br','wbr',
      'img','table','thead','tbody','tfoot','tr','th','td','strong','em','b','i','del','s','mark','sub',
      'sup','ins','pre','code','blockquote','input','section','kbd','small','u','abbr','details','summary'],
    ALLOWED_ATTR: ['class','src','alt','href','title','align','type','checked','start','colspan','rowspan','disabled','open'],
    ALLOW_DATA_ATTR: true, ALLOW_ARIA_ATTR: false, ADD_URI_SAFE_ATTR: ['src'],
    FORBID_ATTR: ['style','form','srcset','target','id','name','contenteditable','autofocus'],
  })
  if (!safe.includes('data-type="html-')) return safe
  const t = document.createElement('template')
  t.innerHTML = safe
  for (const item of t.content.querySelectorAll('[data-type="html-block"],[data-type="html-inline"]')) {
    const preview = item.querySelector('.vditor-ir__preview,.vditor-wysiwyg__preview')
    if (preview) preview.textContent = item.querySelector('code')?.textContent ?? ''
  }
  return t.innerHTML
}
bridge.localLute = lute => {
  const normalize = (name: string, pre: (s: string) => string, post: (s: string) => string) => {
    const original = lute[name].bind(lute)
    lute[name] = (s: string, ...args: unknown[]) => post(original(pre(s), ...args))
  }
  const identity = (s: string) => s
  for (const fn of ['Md2VditorDOM','Md2VditorIRDOM','Md2HTML']) normalize(fn, identity, clean)
  for (const fn of ['SpinVditorDOM','SpinVditorIRDOM','HTML2VditorDOM','HTML2VditorIRDOM']) normalize(fn, restore, clean)
  for (const fn of ['VditorDOM2Md','VditorIRDOM2Md']) normalize(fn, restore, identity)
  return lute
}

const resolving = new WeakMap<HTMLImageElement, string>()
function populateImages() {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-lmd-src]')) {
    const path = img.dataset.lmdSrc!
    if (resolving.get(img) === path) continue
    resolving.set(img, path)
    if (/^(?!localmd-asset:)(?:[a-z][\w+.-]*:|[\\/])/i.test(path.trim())) {
      img.title = '已阻止远程或绝对路径图片'
      continue
    }
    resource('image', path).then(url => {
      if (img.isConnected && img.dataset.lmdSrc === path) img.src = url
    }).catch(e => { img.title = e.message })
  }
}
new MutationObserver(populateImages).observe(root, {subtree:true, childList:true, attributes:true, attributeFilter:['data-lmd-src']})

bridge.localDiagram = pane => {
  for (const block of pane.querySelectorAll<HTMLElement>('.language-plantuml,.language-puml')) {
    if (block.closest('.vditor-wysiwyg__pre,.vditor-ir__marker--pre')) continue
    const text = block.textContent?.trim()
    if (!text) continue
    setTimeout(async () => {
      if (!block.isConnected || block.textContent?.trim() !== text) return
      try {
        const url = await resource('diagram', text)
        if (!block.isConnected || block.textContent?.trim() !== text) return
        const image = new Image()
        image.alt = 'PlantUML 图表'
        image.src = url
        block.replaceChildren(image)
      } catch (e) {
        if (block.textContent?.trim() !== text) return
        const error = document.createElement('small')
        error.className = 'diagram-error'
        error.textContent = '图表未渲染 · ' + (e instanceof Error ? e.message : '未知错误')
        block.append(error)
      }
    }, 500)
  }
}

// Lute pads table cells and expands the separator row. Keep the original layout
// for untouched tables, without suppressing edits to cell text or column alignment.
const table = /^\|[^\n]*\|[ \t]*\n\|[ \t:\-|]+\|[ \t]*(?:\n\|[^\n]*\|[ \t]*)*/gm
function rememberTables(original: string, serialized: string) {
  const a = original.match(table) ?? []
  const b = serialized.match(table) ?? []
  const compact = (s: string) => s.split('\n').map((line, row) => line.split('|').map(cell =>
    row === 1 ? cell.trim().replace(/-+/g, '-') : cell.trim()).join('|')).join('\n')
  tableLayout = a.length === b.length ? a.map((original, index) => ({
    original: compact(original) === compact(b[index]) ? original : b[index], aligned: b[index],
  })) : []
}
function text() {
  if (!editor) return source
  if (mode === 'sv') return editor.vditor.sv!.element.value
  let tableIndex = 0
  const raw = editor.getValue().replace(table, block => {
    const record = tableLayout[tableIndex++]
    return record?.aligned === block ? record.original : block
  })
  // Lute always appends a terminal LF. Preserve the file's actual terminal newline count.
  return raw.replace(/\n+$/, '') + (source.match(/\n+$/)?.[0] ?? '')
}
function flush() {
  if (loading || readOnly || blocked || composing || !editor) return
  const value = text()
  if (value !== source) {
    source = value
    channel.postMessage({type:'change', value})
  }
}
function permissions() {
  if (!editor) return
  if (readOnly || blocked) {
    editor.disabled()
    if (mode === 'sv') {
      editor.vditor.sv!.element.disabled = false
      editor.vditor.sv!.element.readOnly = true
    }
  } else {
    editor.enable()
    editor.vditor.sv!.element.readOnly = false
  }
  root.classList.toggle('locked', readOnly || blocked)
  guard.hidden = !blocked || readOnly
}
function compareConversion(before: string, after: string) {
  blocked = before !== after
  guard.replaceChildren()
  if (!blocked) return
  const details = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = '此模式会调整 Markdown 格式，已保护原文。查看差异'
  details.append(summary)
  let index = 0
  while (index < before.length && before[index] === after[index]) index++
  const compare = document.createElement('pre')
  compare.textContent = ['原文：' + before.slice(Math.max(index-45, 0), index+125), '转换：' + after.slice(Math.max(index-45, 0), index+125)].join('\n')
  details.append(compare)
  const accept = document.createElement('button')
  accept.textContent = '允许转换'
  accept.onclick = () => { blocked = false; permissions(); flush() }
  const note = document.createElement('span')
  note.textContent = '切到分屏可直接编辑原文'
  guard.append(details, note, accept)
}
async function upload(files: File[]) {
  if (blocked || readOnly || !editor) return null
  const start = epoch
  try {
    for (const file of files) {
      const path = await request('upload', file)
      if (typeof path !== 'string' || /[\r\n<>]/.test(path)) throw new Error('图片路径无效')
      if (start !== epoch || readOnly || blocked) throw new Error('编辑状态已变化，请重新插入图片')
      const name = file.name.replace(/[\[\]\\\r\n<>]/g, '').replace(/\.[^.]+$/, '') || '图片'
      editor.insertMD('![' + name + '](' + path + ')')
      flush()
    }
  } catch (e) { report(e) }
  return null
}

function mount(state: State) {
  if (composing || loading) { latestState = state; return }
  if (editor && state.mode === mode && (state.value === undefined || state.value === source)) {
    if (readOnly !== state.readOnly) { readOnly = state.readOnly; permissions() }
    return
  }
  if (state.value === undefined) flush()
  const existing = editor?.vditor[mode]!.element
  const ratio = existing ? existing.scrollTop / Math.max(existing.scrollHeight - existing.clientHeight, 1) : 0
  loading = true
  const localEpoch = ++epoch
  source = state.value ?? source
  mode = state.mode
  readOnly = state.readOnly
  editor?.destroy()
  editor = new Vditor('editor', {
    mode, value: source, lang: 'zh_CN', i18n: window.VditorI18n, height: '100%', width: '100%', cache:{enable:false},
    cdn:'/offline', undoDelay: 90, placeholder:'开始编辑…',
    toolbar: ['undo','redo','|','headings','bold','italic','strike','|','list','ordered-list','check','quote',
      '|','inline-code','code','link','upload','table','line'],
    toolbarConfig: {pin:true}, resize:{enable:false}, upload:{handler: files => upload(Array.from(files)), accept:'image/png,image/jpeg,image/gif,image/webp'},
    preview:{maxWidth:850, mode:'both', delay:130, actions:[], hljs:{enable:false},
      markdown:{sanitize:true}, render:{media:{enable:false}}},
    after: () => {
      if (!editor || localEpoch !== epoch) return
      try {
        rememberTables(source, mode === 'sv' ? source : editor.getValue())
        compareConversion(source, text())
        permissions()
        const current = editor.vditor[mode]!.element
        current.scrollTop = ratio * Math.max(0, current.scrollHeight - current.clientHeight)
        loading = false
        channel.postMessage({type:'ready'})
        if (latestState) { const next = latestState; latestState = undefined; mount(next) }
      } catch (e) { report(e); channel.postMessage({type:'failed'}) }
    },
    input: () => { if (localEpoch === epoch) flush() }
  })
}

window.addEventListener('message', e => {
  if (channel || e.source !== parent || e.origin !== location.origin || e.data?.type !== 'connect' || !e.ports[0]) return
  channel = e.ports[0]
  channel.onmessage = ({data}) => {
    if (data.type === 'state') {
      try { mount(data) } catch (e) { report(e); channel.postMessage({type:'failed'}) }
    } else if (data.type === 'reply') {
      const item = pending.get(data.id)
      pending.delete(data.id)
      if (data.error) item?.reject(new Error(data.error))
      else item?.resolve(data.result)
    }
  }
  channel.postMessage({type:'hello',challenge:e.data.challenge})
})
window.addEventListener('unhandledrejection', event => {
  if (!channel) return
  report(event.reason)
  if (loading) channel.postMessage({type:'failed'})
})
window.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    e.stopImmediatePropagation()
    if (!composing && !readOnly && !blocked) { flush(); channel.postMessage({type:'save'}) }
  }
}, true)
window.addEventListener('compositionstart', () => {
  composing = true
  channel.postMessage({type:'composing',active:true})
}, true)
window.addEventListener('compositionend', () => {
  composing = false
  setTimeout(() => {
    flush()
    channel.postMessage({type:'composing',active:false})
    if (latestState) { const next = latestState; latestState = undefined; mount(next) }
  }, 0)
}, true)
window.addEventListener('input', () => queueMicrotask(flush), true)
window.addEventListener('blur', flush)
window.addEventListener('click', e => {
  if (e.target instanceof Element && e.target.closest('a')) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
}, true)
window.addEventListener('dragover', e => e.preventDefault(), true)
for (const name of ['paste', 'drop'] as const) {
  window.addEventListener(name, (e: ClipboardEvent | DragEvent) => {
    const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer
    if (!data) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (!editor || readOnly || blocked) return
    if (data.files.length) void upload(Array.from(data.files))
    else {
      const content = data.getData('text/plain')
      if (!content) return
      if (mode === 'sv') editor.insertMD(content)
      else document.execCommand('insertText', false, content)
      flush()
    }
  }, true)
}
window.addEventListener('pagehide', () => {
  for (const url of urls.values()) void url.then(value => URL.revokeObjectURL(value), () => {})
  urls.clear()
})
