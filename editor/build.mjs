import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, basename } from 'node:path'
import { createHash } from 'node:crypto'

const read = path => readFile(path, 'utf8')
const root = resolve('node_modules/vditor')
const { version } = JSON.parse(await read(root + '/package.json'))
if (version !== '4.0.1') throw new Error('Vditor 版本改变，请复核渲染和离线补丁')
const disabled = new Set(['abc', 'chart', 'flowchart', 'graphviz', 'markmap',
  'mermaid', 'mindmap', 'SMILES', 'wavedrom', 'media', 'code'])
const patched = new Set()
const offline = {
  name: 'localmd-vditor',
  setup(builder) {
    builder.onResolve({ filter: /^vditor$/ }, () => ({path: root + '/src/index.ts'}))
    builder.onLoad({ filter: /[\\/]vditor[\\/]src[\\/].*\.ts$/ }, async ({path}) => {
      const file = basename(path, '.ts')
      const result = contents => ({contents, loader: 'ts'})
      if (file === 'addStyle') return result('export const addStyle = () => {}')
      if (file === 'addScript') {
        patched.add(file)
        return result('export const addScript = () => Promise.resolve(); export const addScriptSync = () => {}')
      }
      if (file === 'plantumlRender') {
        patched.add(file)
        return result('export const plantumlRender = root => window.localDiagram(root)')
      }
      if (file === 'mathRender') {
        patched.add(file)
        return result('export const mathRender = (root = document) => window.localMath(root)')
      }
      if (file === 'highlightRender') {
        patched.add(file)
        return result('export const highlightRender = (_options, root = document) => window.localHighlight(root)')
      }
      if (file.endsWith('Render') && disabled.has(file.slice(0, -6))) {
        return result('export const ' + file + ' = () => {}')
      }
      const original = await read(path)
      if (file === 'index' && /[\\/]hint[\\/]index\.ts$/.test(path)) {
        const flip = 'if (this.element.getBoundingClientRect().bottom > window.innerHeight) {\n            this.element.style.top = `${y - this.element.offsetHeight}px`;\n        }'
        const lf = original.replace(/\r\n/g,'\n')
        if(!lf.includes(flip))throw new Error('Vditor completion positioning has changed')
        return result(lf.replace(flip,'window.localFitSuggestion(this.element, editorElement, y, lineHeight || 22);'))
      }
      if (original.includes('import * as DiffMatchPatch')) {
        return result(original.replace('import * as DiffMatchPatch', 'import DiffMatchPatch'))
      }
      if (file === 'setLute') {
        if (!original.includes('return lute;')) throw new Error('Lute adapter has changed')
        patched.add(file)
        return result(original.replace('return lute;', 'return window.localLute(lute);'))
      }
      if (file === 'processCode') return result(original.replace('language === "plantuml"', 'language === "plantuml" || language === "puml"'))
      if (file === 'highlightToolbarWYSIWYG') {
        // The image popover must edit the durable reference, never a sandbox blob URL.
        const hook = 'vditor.wysiwyg.popover.setAttribute("data-top", (targetElement.offsetTop - 21).toString());'
        // Upstream replaces code DOM on input (including paste and IME) before
        // its next toolbar pass. Retarget only the still-open source at the
        // original code block's slot; never write to a detached preview.
        const langInput = 'language.oninput = (e: InputEvent) => {'
        const langTarget = `const codeIndex = Array.from(vditor.wysiwyg.element.querySelectorAll(".vditor-wysiwyg__block[data-type=code-block]")).indexOf(blockRenderElement);
                ${langInput}
                    if (!vditor.wysiwyg.element.contains(blockRenderElement)) {
                        const live = vditor.wysiwyg.element.querySelectorAll(".vditor-wysiwyg__block[data-type=code-block]")[codeIndex] as HTMLElement;
                        const source = live?.firstElementChild as HTMLElement;
                        if (!source?.classList.contains("vditor-wysiwyg__pre") || getComputedStyle(source).display === "none") return;
                        const visible = Array.from(vditor.wysiwyg.element.querySelectorAll(".vditor-wysiwyg__block[data-type=code-block] > .vditor-wysiwyg__pre")).filter(el => getComputedStyle(el).display !== "none");
                        if (visible.length !== 1 || visible[0] !== source) return;
                        blockRenderElement = live;
                    }
                    const codeElement = blockRenderElement.firstElementChild.firstElementChild;`
        if (!original.includes(hook) || !original.includes(langInput)) throw new Error('Vditor context-popover adapter has changed')
        return result(original.replace(langInput, langTarget).replace(hook, hook + '\n window.localContextPanel(vditor.wysiwyg.popover, targetElement);')
          .replace('imgElement.getAttribute("src")', 'imgElement.getAttribute("data-lmd-src")')
          .replace('imgElement.setAttribute("src", inputElement.value);',
            'imgElement.removeAttribute("src"); imgElement.setAttribute("data-lmd-src", inputElement.value);'))
      }
      if (file === 'constants') return result(original.replace(/https:\/\/unpkg.com\/vditor@[^'"\s]+?\}/, '/offline'))
      if (file === 'function') return result(original.replace(/return Function\(.*$/m, 'return JSON.parse(text);'))
      if (file === 'getMarkdown') {
        // Vditor adds an implicit final LF in split mode. Read the native textarea instead.
        return result(original.replace(/return code160to32\(.*vditor.sv.element.value.*;/, 'return vditor.sv.element.value;'))
      }
    })
  }
}
const output = await build({
  entryPoints: ['editor/sandbox.ts'], bundle: true, format: 'iife', write: false,
  tsconfigRaw: {compilerOptions: {useDefineForClassFields: false}},
  minify: true, legalComments: 'inline', define: {VDITOR_VERSION: JSON.stringify(version)},
  target: ['es2022'], plugins: [offline], loader: {'.less': 'empty'}
})
if (patched.size !== 5) throw new Error('离线补丁未完整应用')
const parts = await Promise.all(['lute/lute.min', 'icons/ant', 'i18n/zh_CN'].map(name => read(root + '/dist/js/' + name + '.js')))
const highlight = root + '/dist/js/highlight.js'
const highlightLicense = await read(highlight + '/LICENSE')
parts.push('/*\n' + highlightLicense.replaceAll('*/', '* /') + '\n*/', await read(highlight + '/highlight.min.js'))
const katex = resolve('node_modules/katex')
const { version: katexVersion } = JSON.parse(await read(katex + '/package.json'))
if (katexVersion !== '0.19.1') throw new Error('KaTeX 版本改变，请复核 MathML 离线及安全配置')
const katexLicense = await read(katex + '/LICENSE')
parts.push('/*\n' + katexLicense.replaceAll('*/', '* /') + '\n*/', await read(katex + '/dist/katex.min.js'))
parts.push(output.outputFiles[0].text)
const js = parts.join('\n;\n').replace(/<\/script/gi, '<\\/script').replace(/\r\n?/g, '\n')
if (js.includes('www.plantuml.com/plantuml') || js.includes('unpkg.com/vditor@')) throw new Error('发现未修补的远程依赖')
const hash = 'sha256-' + createHash('sha256').update(js).digest('base64')
const css = (await Promise.all([read(root + '/dist/index.css'), read(root + '/dist/css/content-theme/light.css'), read(highlight + '/styles/github.min.css'), read('editor/sandbox.css'), read('editor/outline.css'), read('editor/folds.css'), read('editor/native-popovers.css')])).join('\n')
const csp = "default-src 'none'; script-src '" + hash + "'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'"
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="' + csp + '"><style>' + css + '</style></head>' +
  '<body><div id="guard" hidden></div><div id="editor"></div><script>' + js + '</script></body></html>'
// Candidate builds can be verified without touching an editor in use.
const outDir = resolve(process.env.LOCALMD_EDITOR_OUT_DIR || 'dist/web')
await mkdir(outDir, {recursive:true})
await writeFile(resolve(outDir, 'editor.html'), html)
await writeFile(resolve(outDir, 'editor.sha256'), hash)
console.log('Vditor ' + version + ' 已离线打包，沙箱脚本摘要 ' + hash)
