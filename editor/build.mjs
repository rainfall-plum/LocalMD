import {createPatchAudit} from './vditor-patch-guards.mjs'
import {adaptListKeys} from './list-keyboard-adapter.mjs'
import {patchLuteAutolink} from './lute-autolink-patch.mjs'
import {patchLuteRichFidelity} from './lute-rich-fidelity-patch.mjs'
import {patchDmpHalfMatch} from './dmp-halfmatch-patch.mjs'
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
const audit = createPatchAudit()
let dmpLoads=0
const offline = {
  name: 'localmd-vditor',
  setup(builder) {
    builder.onLoad({filter:/[\\/]diff-match-patch[\\/]index\.js$/},async ({path})=>{
      if(++dmpLoads!==1)throw Error('Duplicate DMP target')
      const pkg=JSON.parse(await read(resolve(path,'../package.json')))
      return {contents:patchDmpHalfMatch(pkg.version,await read(path)),loader:'js'}
    })
    builder.onResolve({ filter: /^localmd:code-indent$/ }, () => ({path:resolve('editor/code-indent.ts')}))
    builder.onResolve({filter:/^localmd:edit-command$/},()=>({path:resolve('editor/edit-command.ts')}))
    builder.onResolve({filter:/^localmd:table-navigation$/},()=>({path:resolve('editor/table-navigation.ts')}))
    builder.onResolve({filter:/^localmd:inline-code-selection$/},()=>({path:resolve('editor/inline-code-selection.ts')}))
    builder.onResolve({filter:/^localmd:fold-view$/},()=>({path:resolve('editor/fold-view.ts')}))
    builder.onResolve({filter:/^localmd:native-history$/},()=>({path:resolve('editor/native-history.ts')}))
    builder.onResolve({ filter: /^vditor$/ }, () => ({path: root + '/src/index.ts'}))
    builder.onResolve({filter:/^localmd:list-keyboard$/},()=>({path:resolve('editor/list-keyboard.ts')}))
    builder.onLoad({ filter: /[\\/]vditor[\\/]src[\\/].*\.ts$/ }, async ({path}) => {
      const file = basename(path, '.ts')
      const id = path.replaceAll('\\', '/').split('/vditor/src/').at(-1)
      const original = await read(path)
      const {edit, expect, finish} = audit.module(id, original)
      const result = contents => { finish(); return {contents, loader: 'ts'} }
      if (file === 'addStyle') return result('export const addStyle = () => {}')
      if (file === 'addScript') {
        return result('export const addScript = () => Promise.resolve(); export const addScriptSync = () => {}')
      }
      if (file === 'plantumlRender') {
        return result('export const plantumlRender = root => window.localDiagram(root)')
      }
      if (file === 'mathRender') {
        return result('export const mathRender = (root = document) => window.localMath(root)')
      }
      if (file === 'highlightRender') {
        return result('export const highlightRender = (_options, root = document) => window.localHighlight(root)')
      }
      if (file.endsWith('Render') && disabled.has(file.slice(0, -6))) {
        return result('export const ' + file + ' = () => {}')
      }
      if (file === 'index' && /[\\/]hint[\\/]index\.ts$/.test(path)) {
        const flip = 'if (this.element.getBoundingClientRect().bottom > window.innerHeight) {\n            this.element.style.top = `${y - this.element.offsetHeight}px`;\n        }'
        const lf = original.replace(/\r\n/g,'\n')
        if(!lf.includes(flip))throw new Error('Vditor completion positioning has changed')
        const language='this.recentLanguage = value.trimRight();'
        expect(lf, 'if (preBeforeElement) {')
        const info=lf.indexOf('if (preBeforeElement) {'),end=lf.indexOf(language,info)
        // The WYS branch has a second identical assignment; check only the IR branch's bounded span.
        expect(lf.slice(info, info + 850), language)
        if(info<0||end<0||end-info>850)throw Error('Vditor IR language-completion adapter changed')
        const moved=lf.slice(0,end)+'focusCodeStart(preBeforeElement.nextElementSibling?.querySelector("code"));\n                '+lf.slice(end)
        return result('import {focusCodeStart} from "localmd:code-indent";\n'+edit(moved).replace(flip,'window.localFitSuggestion(this.element, editorElement, y, lineHeight || 22);').value)
      }
      // The clipboard adapter uses this narrow block insertion for a fully
      // selected/empty plain paragraph. Parse once, replace only that block,
      // render newly inserted previews and keep the ordinary undo/input batch.
      if (/[/\\]vditor[/\\]src[/\\]index\.ts$/.test(path)) {
        const marker = '    public insertMD(md: string) {'
        const js = original.replace(/\r\n/g,'\n')
        if (js.split(marker).length !== 2) throw new Error('Vditor Markdown insertion changed')
        return result(edit(js).replace('import {execAfterRender, insertEmptyBlock} from "./ts/util/fixBrowserBehavior";', 'import {execAfterRender, insertEmptyBlock} from "./ts/util/fixBrowserBehavior";\nimport {renderToc} from "./ts/util/toc";').replace(marker, `    public localCommitHeadingChange() {
            const v = this.vditor;
            renderToc(v);
            v.outline.render(v);
            execAfterRender(v,{enableAddUndoStack:false,enableHint:false,enableInput:false});
        }

    public localInsertMarkdownBlock(md: string, paragraph: HTMLElement, suffix?: string, inlinePrefix?: string) {
            const v = this.vditor;
            const mode = v.currentMode;
            if (mode === "sv") return false;
            const pane = v[mode].element;
            if ((paragraph!==pane && paragraph.parentElement !== pane) || !pane.isContentEditable) return false;
            const template = document.createElement("template");
            template.innerHTML = mode === "ir" ? v.lute.Md2VditorIRDOM(md) : v.lute.Md2VditorDOM(md);
            const inserted = Array.from(template.content.children) as HTMLElement[];
            if (window.localTaskProjectionUnsafe?.() || !inserted.length) return false;
            const last = inserted[inserted.length - 1];
            const range = document.createRange();
            if(suffix!==undefined){
                // Validate the detached projection before replacing the live P.
                if(inserted.some(p=>!p.matches("p[data-block]")))return false;
                const values=inserted.map(p=>(p.textContent||"").replace(/\\n$/, ""));
                const lastText=last.lastChild;
                const plain=inserted.every(p=>Array.from(p.childNodes).every(n=>n.nodeType===3)) &&
                    values.join("\\n\\n")===md.replace(/\\n$/, "");
                if(!plain){
                    // A text-only clipboard can contain intentional Markdown.
                    // Limit this path to ordinary plain-text P boundaries,
                    // inline marks (no lists, links, media, or block changes),
                    // and a full round-trip of the detached candidate source.
                    if(inlinePrefix===undefined || inserted.some(p=>Array.from(p.querySelectorAll("*")).some(
                        e=>!e.matches("strong,em,b,i,s,del,code,span.vditor-ir__marker,span[data-type=strong],span[data-type=em],span[data-type=s],span[data-type=code]"))))
                        return false;
                    const firstText=inserted[0].firstChild;
                    if(inlinePrefix&&(firstText?.nodeType!==3||!(firstText.textContent||"").startsWith(inlinePrefix)))return false;
                    const projected=mode==="ir"?v.lute.VditorIRDOM2Md(template.innerHTML):v.lute.VditorDOM2Md(template.innerHTML);
                    if(window.localTaskProjectionUnsafe?.()||projected.replace(/\\n+$/,"")!==md.replace(/\\n+$/,""))return false;
                }
                // Keep the unchanged suffix unformatted and put the caret
                // directly before it; an empty suffix may end at a mark.
                if(suffix&&(lastText?.nodeType!==3||!(lastText.textContent||"").replace(/\\n$/, "").endsWith(suffix)))return false;
            }
            if(paragraph===pane)pane.replaceChildren(template.content);else paragraph.replaceWith(template.content);
            if (last.matches("p,h1,h2,h3,h4,h5,h6")) {
                // Lute includes a terminal newline for the paragraph. Put the
                // native caret before that marker so the next keystroke stays
                // at the end of what was pasted, not in the next document block.
                const text = last.lastChild;
                if (text?.nodeType === 3) {
                    const value = text.textContent || "";
                    range.setStart(text, value.replace(/\\n$/, "").length-(suffix?.length??0));
                } else range.selectNodeContents(last);
                range.collapse(false);
            } else {
                range.setStartAfter(last);
                range.collapse(true);
            }
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            this.localCommitBlockPaste(inserted);
            return true;
        }

        public localCommitBlockPaste(inserted: HTMLElement[]) {
            const v = this.vditor;
            for (const block of inserted) {
                block.querySelectorAll(".vditor-wysiwyg__preview[data-render='2'],.vditor-ir__preview[data-render='2']")
                    .forEach((preview: HTMLElement) => {
                        if (preview.firstElementChild) processCodeRender(preview, v);
                    });
            }
            v.outline.render(v);
            execAfterRender(v);
        }

` + marker).value)
      }
      // Keep Vditor's typing batch, but take its pending snapshot before
      // undo/redo rather than letting a fast history action overtake it.
      const snapshotTimers = {
        'wysiwyg/afterRenderEvent.ts': ['wysiwyg', 'afterRenderTimeoutId'],
        'ir/process.ts': ['ir', 'processTimeoutId'],
        'sv/process.ts': ['sv', 'processTimeoutId'],
      }
      const relative = path.replaceAll('\\', '/').split('/src/ts/').at(-1)
      // Vditor replaces the WYSIWYG heading wrapper on a native level change.
      // Keep only the authored heading anchor when both wrappers are headings;
      // a paragraph conversion must not acquire a hidden ID.
      // Source mode has a real textarea. Upstream uses the optional options.tab
      // without a default and overwrites complete text selections.
      if(relative==='wysiwyg/input.ts'){
        const start='let blockElement = hasClosestBlock(range.startContainer);'
        if(!original.includes(start))throw Error('Vditor WYS typed fence changed')
        return result('import {plainFenceOpener} from "localmd:code-indent";\n'+edit(original).replace(start,start+`
    if (event && !event.isComposing && blockElement && plainFenceOpener(blockElement)) {
        afterRenderEvent(vditor);
        return;
    }`).value)
      }
      if(relative==='ir/input.ts'){
        // Lute rebuilds the current table on ordinary cell typing. Transfer
        // its original whitespace witness only for this exact one-for-one
        // replacement. Never rediscover a table by name, row text or position.
        const at='blockElement.outerHTML = html;'
        if(original.split(at).length!==2)throw Error('Vditor inline-table replacement changed')
        return result(edit(original).replace(at,`if (blockElement.tagName === "TABLE" && event && ["insertText","deleteContentBackward","deleteContentForward"].includes(event.inputType)) {
            const old=blockElement, parent=old.parentElement, prev=old.previousElementSibling, next=old.nextElementSibling;
            old.outerHTML=html;
            const same=prev ? prev.nextElementSibling : parent.firstElementChild;
            if(same?.tagName==="TABLE" && same.nextElementSibling===next) window.localTableReplacement(old,same);
        } else {blockElement.outerHTML = html;}`).value)
      }
      if(relative==='ir/expandMarker.ts'){
        // Marker expansion only changes CSS classes. Reinstalling the same
        // native noncollapsed Range in keyup turns a backward selection into
        // a forward one. Keep the selected glyphs AND the active end. Leave
        // the original collapsed Safari caret path and changed ranges alone.
        const anchor='setSelectionFocus(range);'
        if(original.split(anchor).length!==2)throw Error('Vditor IR marker selection hook changed')
        return result(edit(original).replace(anchor,`const selected=window.getSelection();
        const current=selected?.rangeCount ? selected.getRangeAt(0) : undefined;
        if (range.collapsed || !current ||
            current.startContainer!==range.startContainer || current.startOffset!==range.startOffset ||
            current.endContainer!==range.endContainer || current.endOffset!==range.endOffset) {
            setSelectionFocus(range);
        }`).value)
      }
      if(relative==='ir/processKeydown.ts'){
        const toBody='range.selectNodeContents(preBeforeElement.nextElementSibling.firstChild);',src=original.replace(/\r\n/g,'\n')
        if(!src.includes(toBody))throw Error('Vditor IR fence body change')
        // IR normally inserts literal formatting markers before fixList. A
        // proven in-item continuation must reach its owner with the original
        // selection and emphasis intact; literal code keeps the native path.
        const split='range.startOffset < newlineElement.textContent.length)'
        return result('import {planContinuationBreak} from "localmd:list-keyboard";\nimport {focusCodeStart} from "localmd:code-indent";\n'+
          edit(src).replace(split,'range.startOffset < newlineElement.textContent.length && (event.keyCode===229 || event.ctrlKey || event.metaKey || !planContinuationBreak(range)))').replace(toBody+'\n            range.collapse(true);','focusCodeStart(preBeforeElement.nextElementSibling?.querySelector("code"));').value)
      }
      if (relative === 'sv/processKeydown.ts') {
        const js=original.replace(/\r\n/g,'\n'), start=js.indexOf('    const element = vditor.sv.element;'),
          end=js.indexOf('    event.preventDefault();',start)
        expect(js, '    const element = vditor.sv.element;')
        expect(js.slice(start,end), 'setRangeText(vditor.options.tab')
        if(start<0||end<0||!js.slice(start,end).includes('setRangeText(vditor.options.tab'))throw Error('Vditor source indentation adapter changed')
        return result('import {indentSourceArea} from "localmd:code-indent";\n'+js.slice(0,start)+
          '    if (event.keyCode === 229 || vditor.sv.element.readOnly || vditor.sv.element.disabled) return false;\n'+
          '    if (indentSourceArea(vditor.sv.element,event.shiftKey,source=>vditor.lute.RenderJSON(source))) processAfterRender(vditor);\n'+js.slice(end))
      }
      if (relative === 'wysiwyg/setHeading.ts') {
        const source = original.replace(/\r\n/g, '\n')
        const marker = 'const replaceBlockElement = (element: HTMLElement, tagName: string) => {\n    const blockElement = createBlockElement(element, tagName);'
        if (source.split(marker).length !== 2) throw new Error('Vditor heading anchor adapter changed')
        return result(edit(source).replace(marker, marker + `
    if (/^H[1-6]$/.test(element.tagName) && /^h[1-6]$/i.test(tagName)) {
        const anchor = element.getAttribute("data-id");
        if (anchor !== null) blockElement.setAttribute("data-id", anchor);
    }`).value)
      }
      if (relative === 'wysiwyg/processKeydown.ts') {
        // The native undo bookmark may split a text node at the caret. End of
        // that text node is not end of the H6; it might also be inside bold.
        const source = original.replace(/\r\n/g, '\n')
        const check = 'headingElement.tagName === "H6" && startContainer.textContent.length === range.startOffset &&\n            !isCtrl(event) && !event.shiftKey && !event.altKey && event.key === "Enter"'
        const insert = 'startContainer.parentElement.insertAdjacentElement("afterend", pTempElement);'
        if (source.split(check).length !== 2 || source.split(insert).length !== 2) throw new Error('Vditor H6 Enter adapter changed')
        return result(edit(source).replace(check, `headingElement.tagName === "H6" && range.collapsed &&
            event.key === "Enter" && !isCtrl(event) && !event.shiftKey && !event.altKey && (() => {
                const tail = range.cloneRange();
                tail.setEnd(headingElement, headingElement.childNodes.length);
                const remaining = tail.cloneContents();
                return !remaining.textContent.replace(/\\u200b/g, "") && !remaining.querySelector("img,br,input,video,math");
            })()`).replace(insert,'headingElement.insertAdjacentElement("afterend", pTempElement);').value)
      }
      const snapshotTimer = snapshotTimers[relative]
      if (snapshotTimer) {
        const [mode, timer] = snapshotTimer
        const cancel = 'clearTimeout(vditor.' + mode + '.' + timer + ');'
        const schedule = 'vditor.' + mode + '.' + timer + ' = window.setTimeout(() => {'
        const commit = 'vditor.undo.addToUndoStack(vditor);'
        if (![cancel, schedule, commit].every(part => original.includes(part))) throw new Error('Vditor history scheduler changed: ' + relative)
        return result(edit(original).replace(cancel, cancel + '\n    vditor.undo.setPending("' + mode + '", options.enableAddUndoStack);')
          .replace(schedule, schedule + '\n        const pendingUndo = vditor.undo.takePending("' + mode + '");')
          .replace(commit, 'if (pendingUndo) vditor.undo.addToUndoStack(vditor, "scheduled");').value)
      }
      if (relative === 'toolbar/EditMode.ts') {
        // initUI calls setEditMode with source text; interactive mode changes
        // pass an Event. Seed the first snapshot after rendering that text,
        // before the editor announces readiness. An early keystroke would
        // otherwise replace the pending baseline in the 90 ms typing batch.
        const at = '    vditor.undo.resetIcon(vditor);'
        if (original.split(at).length !== 2) throw new Error('Vditor initial undo boundary changed')
        return result(edit(original).replace(at,
          '    if (typeof event === "string" && vditor.undo.takePending(vditor.currentMode)) {\n' +
          '        vditor.undo.addToUndoStack(vditor, "initial");\n    }\n' + at).value)
      }
      if (relative === 'wysiwyg/index.ts') {
        // Plain-text copy of a selection entirely inside one code span should
        // contain the selected glyphs, not Markdown delimiters. Keep the
        // upstream mixed-selection serializer and all native cut handling.
        const old = 'codeText = "\x60" + range.toString() + "\x60";'
        if (original.split(old).length !== 2) throw new Error('Vditor inline copy adapter changed')
        const copy='vditor.lute.VditorDOM2Md(tempElement.innerHTML).trim()'
        return result(edit(original).replace(old, 'codeText = event.type === "copy" ? range.toString() : "\x60" + range.toString() + "\x60";')
          .replace(copy,'window.localTrimTaskClipboard(vditor.lute.VditorDOM2Md(tempElement.innerHTML),tempElement.innerHTML)').value)
      }
      if (relative === 'ir/index.ts') {
        const copy='vditor.lute.VditorIRDOM2Md(tempElement.innerHTML).trim()'
        return result(edit(original).replace(copy,'window.localTrimTaskClipboard(vditor.lute.VditorIRDOM2Md(tempElement.innerHTML),tempElement.innerHTML)').value)
      }
      if (relative === 'undo/index.ts') {
        const checks = ['private stackSize = 50;', 'private resetStack() {', 'public undo(vditor: IVditor) {', 'public redo(vditor: IVditor) {']
        const mutation = 'return;\n        }\n        '
        let js = original.replace(/\r\n/g, '\n')
        if (!checks.every(part => js.includes(part))) throw new Error('Vditor undo adapter changed')
        // A history shortcut is not a new edit. Upstream recordFirstPosition()
        // inserts/removes a bookmark in the live rich DOM. With a single native
        // seed and no step to replay, that splits a collapsed caret at the end
        // of a Text into a noncollapsed range. Do not record a first edit for
        // the same platform-aware Undo/Redo hotkeys handled by Vditor itself.
        // Leave actual typing/composition, SV and native stack ownership alone.
        const recordFirst = 'public recordFirstPosition(vditor: IVditor, event: KeyboardEvent) {'
        js='import {matchHotKey as localHistoryHotKey} from "../util/hotKey";\n'+edit(js)
          .replace(recordFirst,recordFirst+'\n        if (vditor.currentMode !== "sv" && !event.isComposing && (localHistoryHotKey("⌘Z",event) || localHistoryHotKey("⌘Y",event))) return;').value
        js = edit(js).replace(checks[0], checks[0] + '\n    private pending = new Set<string>();'
          + '\n    public setPending(mode: string, pending: boolean) {'
          + '\n        if (pending) this.pending.add(mode); else this.pending.delete(mode);'
          + '\n    }'
          + '\n    public takePending(mode: string) { return this.pending.delete(mode); }' + `
    private localHistory = new NativeHistoryTracker();
    public localDiscardRedo(mode: "wysiwyg" | "ir" | "sv") {
        this[mode].redoStack.length = 0;
        this[mode].hasUndo = false;
    }
    public localHistoryState(mode: "wysiwyg" | "ir" | "sv") {
        const state = this[mode];
        return this.localHistory.state(mode, state.undoStack, state.redoStack, this.pending.has(mode));
    }
    private localHistoryEditable(vditor: IVditor) {
        const pane = vditor[vditor.currentMode].element;
        return pane.isConnected && !vditor[vditor.currentMode].composingLock &&
            (vditor.currentMode === "sv" ? !vditor.sv.element.disabled && !vditor.sv.element.readOnly : pane.isContentEditable);
    }
    private localHistoryExtraIcons(vditor: IVditor) {
        if (!nativeHistoryHooks()?.availability || !vditor.toolbar || !this.localHistoryEditable(vditor)) return;
        const extra = nativeHistoryAvailability(vditor, this.localHistoryState(vditor.currentMode));
        if (extra?.undo) enableToolbar(vditor.toolbar.elements, ["undo"]);
        if (extra?.redo) enableToolbar(vditor.toolbar.elements, ["redo"]);
    }
    public localHistoryRefresh(vditor: IVditor) {
        if (this.localHistoryEditable(vditor)) this.resetIcon(vditor);
    }
    private localHistoryBegin(vditor: IVditor, direction: NativeHistoryDirection) {
        if (!nativeHistoryHooks()?.receipt) return;
        const before = this.localHistoryState(vditor.currentMode);
        if (direction === "undo" ? !before.canUndo : !before.canRedo) return;
        const token = this.localHistory.action(vditor.currentMode, direction);
        const action = {direction,token,before};
        emitNativeHistory(vditor, {kind:"apply",phase:"before",...action});
        return action;
    }
    private localHistoryFinish(vditor: IVditor, action: ReturnType<Undo["localHistoryBegin"]>) {
        if (action) emitNativeHistory(vditor, {kind:"apply",phase:"after",...action,after:this.localHistoryState(vditor.currentMode)});
        if (nativeHistoryHooks()?.availability) this.localHistoryRefresh(vditor);
    }
    private localHistoryAtBoundary(vditor: IVditor, direction: NativeHistoryDirection) {
        if (nativeHistoryHooks()?.boundary) nativeHistoryBoundary(vditor, direction, this.localHistoryState(vditor.currentMode));
    }
`)
          .replace(checks[1], checks[1] + '\n        this.pending.clear();\n        this.localHistory.reset();').value
        for (const marker of checks.slice(2)) {
          expect(js, marker)
          const start = js.indexOf(marker)
          const at = js.indexOf(mutation, start)
          if (at < 0 || at - start > 350) throw new Error('Vditor undo permission guard changed')
          expect(js.slice(start, at + mutation.length), mutation)
          const end = at + mutation.length
          js = js.slice(0, end)
            + 'if (vditor[vditor.currentMode].composingLock) return;\n        '
            + 'if (nativeHistoryHooks()?.allow && !nativeHistoryAllowed(vditor, "' + (marker === checks[2] ? 'undo' : 'redo') + '", this.localHistoryState(vditor.currentMode))) return;\n        '
            + 'if (this.takePending(vditor.currentMode)) this.addToUndoStack(vditor, "pending");\n        '
            + js.slice(end)
        }
        // The same native history methods own both keyboard and toolbar.
        // Only actual accepted pushes/applies publish their stack identity;
        // the document owner separately proves the resulting Markdown. No
        // new key handler, timer, serialization or fuzzy source replay.
        const clearHistory = `public clearStack(vditor: IVditor) {
        this.resetStack();
        this.resetIcon(vditor);
    }`
        const iconEnd = `        } else {
            disableToolbar(vditor.toolbar.elements, ["redo"]);
        }
    }

    public undo(vditor: IVditor) {`
        const undoPop = `if (this[vditor.currentMode].undoStack.length < 2) {
            return;
        }
        const state = this[vditor.currentMode].undoStack.pop();`
        const redoPop = `const state = this[vditor.currentMode].redoStack.pop();
        if (!state) {
            return;
        }`
        const actualPush = `this[vditor.currentMode].lastText = text;
        this[vditor.currentMode].undoStack.push(patchList);`
        const pushEnd = `if (this[vditor.currentMode].undoStack.length > 1) {
            enableToolbar(vditor.toolbar.elements, ["undo"]);
        }
    }

    private renderDiff`
        js = edit(js).replace(clearHistory, `public clearStack(vditor: IVditor) {
        const before = nativeHistoryHooks()?.receipt ? this.localHistoryState(vditor.currentMode) : undefined;
        this.resetStack();
        if (before) emitNativeHistory(vditor, {kind:"reset",before,after:this.localHistoryState(vditor.currentMode)});
        this.resetIcon(vditor);
    }`)
          .replace(iconEnd, iconEnd.replace('\n    }\n\n    public undo', '\n        this.localHistoryExtraIcons(vditor);\n    }\n\n    public undo'))
          .replace(undoPop, `if (this[vditor.currentMode].undoStack.length < 2) {
            this.localHistoryAtBoundary(vditor,"undo");
            return;
        }
        const localAction = this.localHistoryBegin(vditor,"undo");
        const state = this[vditor.currentMode].undoStack.pop();`)
          .replace('hidePanel(vditor, ["hint"]);', 'hidePanel(vditor, ["hint"]);\n        this.localHistoryFinish(vditor,localAction);')
          .replace(redoPop, `const localAction = this.localHistoryBegin(vditor,"redo");
        const state = this[vditor.currentMode].redoStack.pop();
        if (!state) {
            this.localHistoryAtBoundary(vditor,"redo");
            return;
        }`)
          .replace('this.renderDiff(state, vditor, true);', 'this.renderDiff(state, vditor, true);\n        this.localHistoryFinish(vditor,localAction);')
          .replace('public addToUndoStack(vditor: IVditor) {', 'public addToUndoStack(vditor: IVditor, origin: NativeHistoryOrigin = "explicit") {')
          .replace(actualPush, `const localBefore = nativeHistoryHooks()?.receipt ? this.localHistoryState(vditor.currentMode) : undefined;
        ${actualPush}`)
          .replace(pushEnd, `if (this[vditor.currentMode].undoStack.length > 1) {
            enableToolbar(vditor.toolbar.elements, ["undo"]);
        }
        if (localBefore) {
            const after = this.localHistoryState(vditor.currentMode);
            if (after.current) emitNativeHistory(vditor,{kind:"snapshot",origin,classification:classifyNativeHistoryPush(localBefore,diff),before:localBefore,after,step:after.current});
        }
        if (nativeHistoryHooks()?.availability) this.localHistoryRefresh(vditor);
    }

    private renderDiff`).value
        js='import {NativeHistoryTracker,nativeHistoryHooks,nativeHistoryAllowed,nativeHistoryBoundary,nativeHistoryAvailability,emitNativeHistory,classifyNativeHistoryPush,type NativeHistoryDirection,type NativeHistoryOrigin} from "localmd:native-history";\n'+js
        // Fold controls decorate hundreds of unchanged rows after the initial
        // snapshot. Diffing those view-only attributes can consume the full
        // one-second diff budget. Normalize only the existing undo clone;
        // leave the live DOM and the original undo/redo transaction intact.
        const foldSnapshot = 'const text = cloneElement.innerHTML;'
        if(js.split(foldSnapshot).length!==2)throw new Error('Vditor fold snapshot hook changed')
        const marks=['let cloneRange: Range;', 'cloneRange = range.cloneRange();', 'range.insertNode(wbrElement);',
          'const cloneElement = vditor[vditor.currentMode].element.cloneNode(true) as HTMLElement;']
        if(marks.some(m=>js.split(m).length!==2))throw new Error('Vditor rich caret snapshot hook changed')
        js=edit(js).replace(marks[0],marks[0]+'\n        let mappedCaret: ReturnType<typeof richSnapshotCaret>;')
          .replace(marks[1],'mappedCaret = richSnapshotCaret(vditor[vditor.currentMode].element, range);\n                if (!mappedCaret) { '+marks[1])
          .replace(marks[2],marks[2]+' }')
          .replace(marks[3],marks[3]+'\n        mappedCaret?.(cloneElement);').value
        js='import {stripFoldView,richSnapshotCaret} from "localmd:fold-view";\n'+edit(js).replace(foldSnapshot,
          'if (cloneElement.hasAttribute("data-lmd-has-folds")) stripFoldView(cloneElement);\n        '+foldSnapshot).value
        const setHistory = 'vditor[vditor.currentMode].element.innerHTML = text;'
        if(js.split(setHistory).length!==2)throw new Error('Vditor table history restore hook changed')
        js=edit(js).replace(marks[3],marks[3]+'\n        if(vditor.currentMode==="ir"||vditor.currentMode==="wysiwyg")window.localSnapshotTableHistory?.(vditor[vditor.currentMode].element,cloneElement);')
          .replace(setHistory,setHistory+'\n            if(vditor.currentMode==="ir"||vditor.currentMode==="wysiwyg")window.localRestoreTableHistory?.(vditor[vditor.currentMode].element);').value
        // A delayed undo snapshot temporarily marks and restores the caret.
        // Restoring a live Range implicitly focuses contenteditable in Chrome,
        // so don't restore it over the heading toolbar's own keyboard focus.
        // Preserve the snapshot and its caret marker; normal editor focus and
        // explicit undo/redo continue to use their original caret restoration.
        const caretRestore = 'if (setFocus && cloneRange) {'
        if (!js.includes(caretRestore)) throw new Error('Vditor undo caret adapter changed')
        js = edit(js).replace(caretRestore, 'if (setFocus && cloneRange && !document.activeElement?.closest(".vditor-toolbar__item")?.firstElementChild?.matches("button[data-type=headings]") && !document.activeElement?.closest(".vditor-panel--none[data-lmd-title=图片属性]")) {').value
        // Undo snapshots insert a transient marker and then restore a Range.
        // addRange() always restores it forwards. Keep the user's active end
        // when a backwards selection in a literal fence is reinstalled.
        const cloneCaret = 'cloneRange = range.cloneRange();', restoreRange = 'setSelectionFocus(cloneRange);'
        if (js.split(cloneCaret).length!==2 || !js.includes('            '+restoreRange))
          throw new Error('Vditor backwards fence selection adapter changed')
        js=edit(js).replace('let cloneRange: Range;', 'let cloneRange: Range; let backwardsFence = false;')
          .replace(cloneCaret, cloneCaret + `
                if (!range.collapsed && setFocus) {
                    const start=range.startContainer.nodeType===3?range.startContainer.parentElement:range.startContainer as Element;
                    const code=start?.closest("pre > code");
                    const sel=getSelection();
                    backwardsFence=!!code && code.contains(range.endContainer) &&
                        (sel.anchorNode!==range.startContainer || sel.anchorOffset!==range.startOffset);
                }`)
          .replace('            '+restoreRange, `            if (backwardsFence) {
                getSelection().setBaseAndExtent(cloneRange.endContainer,cloneRange.endOffset,cloneRange.startContainer,cloneRange.startOffset);
            } else {setSelectionFocus(cloneRange);}`).value
        // A rich history entry can lack its caret bookmark. Resolve the prior
        // caret in the rebuilt editor, rather than placing it outside the PRE
        // and silently dropping the next keystroke.
        const diffRestore = 'private renderDiff(state: DiffMatchPatch.patch_obj[], vditor: IVditor, isRedo: boolean = false) {'
        const outsideCaret = 'const range = getSelection().getRangeAt(0);\n                range.setEndBefore(vditor[vditor.currentMode].element);\n                range.collapse(false);'
        if (!js.includes(diffRestore) || !js.includes(outsideCaret)) throw new Error('Vditor rich undo caret fallback changed')
        js = edit(js).replace(diffRestore, diffRestore + `
        const richElement = vditor.currentMode === "sv" ? undefined : vditor[vditor.currentMode].element;
        const richPath: Array<{index:number;kind:string}> = [];
        const previous = richElement ? getSelection() : undefined;
        let point = previous?.focusNode;
        const offset = previous?.focusOffset || 0;
        const inside = point && richElement?.contains(point);
        if (inside) {
            while (point !== richElement && point.parentNode) {
                richPath.unshift({index:Array.from(point.parentNode.childNodes).indexOf(point as ChildNode), kind:point.nodeName});
                point = point.parentNode;
            }
        }`)
          .replace(outsideCaret, `if (richElement) {
                    let restored: Node = richElement;
                    let matched = inside;
                    for (const {index, kind} of richPath) {
                        const child = restored.childNodes[index];
                        if (!child || child.nodeName !== kind) {
                            matched = false;
                            break;
                        }
                        restored = child;
                    }
                    // A rebuilt node at the same path may now be hidden or
                    // part of a non-editable preview. Use an editable endpoint
                    // instead of manufacturing a caret outside the editor.
                    const target = restored.nodeType === Node.ELEMENT_NODE ? restored as HTMLElement : restored.parentElement;
                    if (!target?.isContentEditable || !target.getClientRects().length ||
                        (restored.nodeType !== Node.TEXT_NODE && restored.nodeType !== Node.ELEMENT_NODE)) {
                        matched = false;
                    }
                    const caret = document.createRange();
                    if (matched) {
                        const length = restored.nodeType === Node.TEXT_NODE ? restored.textContent.length : restored.childNodes.length;
                        caret.setStart(restored, Math.min(offset, length));
                    } else {
                        caret.selectNodeContents(richElement);
                    }
                    caret.collapse(Boolean(matched));
                    setSelectionFocus(caret);
                } else {
                    ${outsideCaret}
                }`).value

        return result(edit(js).replace('import * as DiffMatchPatch', 'import DiffMatchPatch').value)
      }
      if (relative === 'toolbar/Undo.ts' || relative === 'toolbar/Redo.ts') {
        // A newly pending edit is not reflected in the toolbar's disabled
        // class until the timer fires. The history methods check permission
        // and stack availability after resolving that pending edit.
        const guard = '            if (this.element.firstElementChild.classList.contains(Constants.CLASS_MENU_DISABLED)) {\n                return;\n            }\n'
        const js = original.replace(/\r\n/g, '\n')
        if (!js.includes(guard)) throw new Error('Vditor history toolbar changed: ' + relative)
        return result(edit(js).replace(guard, '').replace('import {Constants} from "../constants";\n', '').value)
      }
      if (original.includes('import * as DiffMatchPatch')) {
        return result(edit(original).replace('import * as DiffMatchPatch', 'import DiffMatchPatch').value)
      }
      if (file === 'setLute') {
        if (!original.includes('return lute;')) throw new Error('Lute adapter has changed')
        return result(edit(original).replace('return lute;', 'return window.localLute(lute);').value)
      }
      if (file === 'showCode' && /[\\/]wysiwyg[\\/]showCode\.ts$/.test(path)) {
        // A read-only tab must retain its rendered preview, including on click.
        // Upstream opens an uneditable source panel and Escape cannot close it.
        const first='const previousElement = previewElement.previousElementSibling as HTMLElement;'
        if(!original.includes(first))throw new Error('Vditor WYSIWYG source toggle has changed')
        return result(edit(original).replace(first,'if (!vditor.wysiwyg.element.isContentEditable) return;\n    '+first).value)
      }
      if (file === 'processCode') return result(edit(original).replace('language === "plantuml"', 'language === "plantuml" || language === "puml"').value)
      if(relative==='wysiwyg/toolbarEvent.ts'){
        const inlineSelection = [
          '            } else if (range.startContainer.nodeType === 3) {',
          '                const node = document.createElement("code");',
          '                range.surroundContents(node);',
          '                range.insertNode(node);',
          '                setSelectionFocus(range);',
          '            }'
        ].join('\n')
        const inlineReplacement = [
          '            } else {',
          '                const plan = planWysInlineCode(vditor.wysiwyg.element, range, getSelection());',
          '                const protect = () => vditor.tip.show("无法安全将此选区设为行内代码，已保留原文。请分段操作或切到分屏预览。", 4000);',
          '                if (plan.kind === "whole") {',
          '                    const node = document.createElement("code");',
          '                    node.textContent = plan.literal;',
          '                    node.setAttribute("data-marker", plan.marker);',
          '                    plan.paragraph.replaceChildren(node);',
          '                    range.selectNodeContents(node);',
          '                    setSelectionFocus(range);',
          '                } else if (plan.kind === "protect" || range.startContainer.nodeType !== Node.TEXT_NODE) {',
          '                    protect();',
          '                    return;',
          '                } else {',
          '                    const node = document.createElement("code");',
          '                    // surroundContents rejects a partially selected non-Text',
          '                    // ancestor BEFORE extracting anything. Never retry by',
          '                    // flattening a mixed selection or deleting its content.',
          '                    try { range.surroundContents(node); } catch (error) {',
          '                        if (!(error instanceof DOMException) || error.name !== "InvalidStateError") throw error;',
          '                        protect();',
          '                        return;',
          '                    }',
          '                    range.insertNode(node);',
          '                    setSelectionFocus(range);',
          '                }',
          '            }'
        ].join('\n')
        return result('import {planWysInlineCode} from "localmd:inline-code-selection";\n'+edit(original.replace(/\r\n/g,'\n')).replace("let commandName = actionBtn.getAttribute(\"data-type\");","let commandName = actionBtn.getAttribute(\"data-type\");\n    // A caret inside a real existing link edits that link. Never insert an\n    // empty nested anchor or run unlink at a collapsed caret.\n    if(commandName===\"link\"&&range.collapsed){\n        const start=range.startContainer instanceof Element?range.startContainer:range.startContainer.parentElement;\n        const link=start?.closest(\"a[href]\");\n        if(link instanceof HTMLAnchorElement&&vditor.wysiwyg.element.contains(link)){\n            genAPopover(vditor,link,range);\n            vditor.wysiwyg.popover.querySelectorAll(\"input\")[1]?.focus();\n            return;\n        }\n    }").replace('node.innerHTML = range.toString();','node.textContent = range.toString();').replace(inlineSelection,inlineReplacement).value)
      }
      // Retain Vditor's normal debounce for typing/IME/undo. A real settled
      // editor gesture may consume the *same* pending callback before paint.
      // No duplicate 200ms pass may overwrite its native panel afterwards.
      const settledToolbar=(source,mode,bridge)=>{
        const start='export const highlightToolbar'+(mode==='ir'?'IR':'WYSIWYG')+' = (vditor: IVditor) => {'
        const timer='    vditor.'+mode+'.hlToolbarTimeoutId = window.setTimeout(() => {'
        const end='    }, 200);\n};'
        const normalized=source.replace(/\r\n/g,'\n')
        const pending='localmdPendingToolbar'
        return edit(normalized).replace(start,'const '+pending+' = new WeakMap<IVditor, () => void>();\n'+start)
          .replace(timer,'    const refresh = () => {\n        if ('+pending+'.get(vditor) !== refresh) return;\n        '+pending+'.delete(vditor);')
          .replace(end,'    };\n    '+pending+'.set(vditor,refresh);\n    vditor.'+mode+'.hlToolbarTimeoutId = window.setTimeout(refresh,200);\n};\n'+
            'window.'+bridge+' = (vditor: IVditor, allowMissing: boolean, discardOnly = false) => {\n'+
            '    if (allowMissing && !'+pending+'.has(vditor)) highlightToolbar'+(mode==='ir'?'IR':'WYSIWYG')+'(vditor);\n'+
            '    const pending = '+pending+'.get(vditor); if (!pending) return;\n'+
            '    clearTimeout(vditor.'+mode+'.hlToolbarTimeoutId);\n'+
            '    if (discardOnly) { '+pending+'.delete(vditor); return; } pending();\n};').value
      }
      if (file === 'highlightToolbarIR') return result(settledToolbar(original,'ir','localSettleIRToolbar'))
      if (file === 'highlightToolbarWYSIWYG') {
        // The image popover must edit the durable reference, never a sandbox blob URL.
        const hook = 'vditor.wysiwyg.popover.setAttribute("data-top", (targetElement.offsetTop - 21).toString());'
        // Vditor's generic 200ms toolbar callback can arrive after a
        // subsequent image click already opened the correct property panel.
        const beforeContext = 'const footnotesElement = hasClosestByAttribute(typeElement, "data-type", "footnotes-block");'
        if(!original.includes(beforeContext))throw new Error('Vditor delayed context adapter has changed')
        const imageHistory=/(const updateImg = \(\) => \{[\s\S]*?)(\n    \};)/
        if(!imageHistory.test(original))throw new Error('Vditor image property adapter changed')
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
        // LocalMD's table arrows resolve the live cell instead of capturing a
        // stale row in Vditor's debounced toolbar. Keep upstream notifications.
        const tableMoves = /gen(Up|Down)\(range, tableElement, vditor\);/g
        if ((original.match(tableMoves) || []).length !== 2) throw new Error('Vditor table move adapter has changed')
        return result(settledToolbar(edit(original).replace(beforeContext,'if (window.localPreserveSelectedImagePanel(vditor.wysiwyg.popover, typeElement)) return;\n        '+beforeContext).replace(tableMoves,'', 2).replace(langInput, langTarget).replace(hook, hook + '\n window.localContextPanel(vditor.wysiwyg.popover, targetElement, () => { afterRenderEvent(vditor); highlightToolbarWYSIWYG(vditor) }, element);')
          .replace('imgElement.getAttribute("src")', 'imgElement.getAttribute("data-lmd-src")')
          .replace(imageHistory, '$1\n        afterRenderEvent(vditor, {enableAddUndoStack:true,enableHint:false,enableInput:false});$2')
          .replace("const row = parseInt(input.value, 10) || oldRow;\n                const column = parseInt(input2.value, 10) || oldColumn;","const row = parseInt(input.value, 10) || oldRow;\n                const column = parseInt(input2.value, 10) || oldColumn;\n                // Dimension fields are convenient for growth and empty-cell\n                // shrinkage, but typing a smaller number must not silently\n                // discard authored data. Deliberate per-row/column delete\n                // remains available with the normal table history.\n                if (row < 1 || column < 1 || Array.from(tableElement.rows).some((tr, ri) =>\n                    Array.from(tr.cells).some((cell, ci) => (ri >= row || ci >= column) &&\n                    ((cell.textContent || \"\").replace(/\\u200b/g,\"\").trim() ||\n                     cell.querySelector(\"img,input,svg,video,audio,math,[data-type]\"))))) {\n                    input.value = oldRow.toString();\n                    input2.value = oldColumn.toString();\n                    vditor.tip.show(\"行或列包含正文，已保留数据。确需删除请使用表格的逐行或逐列删除按钮。\", 4000);\n                    return;\n                }")
          .replace('imgElement.setAttribute("src", inputElement.value);',
            'if (imgElement.getAttribute("data-lmd-src") !== inputElement.value) { imgElement.removeAttribute("src"); imgElement.setAttribute("data-lmd-src", inputElement.value); }').value,'wysiwyg','localSettleWysToolbar'))
      }
      if (file === 'fixBrowserBehavior' && /[\\/]util[\\/]fixBrowserBehavior\.ts$/.test(path)) {
        const from = 'export const setTableAlign = (tableElement: HTMLTableElement, type: string) => {'
        const after = '\nexport const isHrMD ='
        const source = adaptListKeys(original.replace(/\r\n/g, '\n'), {edit, expect})
        expect(source, from); expect(source, after)
        const start=source.indexOf(from), end=source.indexOf(after,start)
        if(start<0||end<0||!source.slice(start,end).includes('startContainer.parentElement')||!source.slice(start,end).includes('let currentColumn = 0;'))throw new Error('Vditor table alignment adapter has changed')
        const fixed = from + `
    const selection = getSelection();
    if (!selection?.rangeCount) return;
    // Keep the established range-start column, including a selected whole cell.
    const start = selection.getRangeAt(0).startContainer;
    const element = start.nodeType === Node.ELEMENT_NODE ? start as Element : start.parentElement;
    const cell = element?.closest("td,th") as HTMLTableCellElement | null;
    if (!cell || cell.closest("table") !== tableElement ||
        !cell.contains(selection.getRangeAt(0).endContainer)) return;
    for (const row of Array.from(tableElement.rows)) {
        row.cells[cell.cellIndex]?.setAttribute("align", type);
    }
};
`
        const indent='export const fixCodeBlock = (vditor: IVditor, event: KeyboardEvent, codeRenderElement: HTMLElement, range: Range) => {'
        const tabEnd='if (nextElement) {\n                range.selectNodeContents(nextElement);'
        let edited=source.slice(0,start)+fixed+source.slice(end)
        // WYS alignment shortcuts must not dispatch to a previous cell's
        // delayed popover. Reuse the native IR command on the current cell;
        // the separate structural selection gate already rejects multi-cell
        // or unproved ranges, and setTableAlign rechecks both live endpoints.
        for(const [key,type] of [['L','left'],['C','center'],['R','right']]){
          const original=`if (matchHotKey("⇧⌘${key}", event)) {
            if (vditor.currentMode === "ir") {
                setTableAlign(tableElement, "${type}");
                execAfterRender(vditor);
                event.preventDefault();
                return true;
            } else {
                const itemElement: HTMLElement = vditor.wysiwyg.popover.querySelector('[data-type="${type}"]');
                if (itemElement) {
                    itemElement.click();
                    event.preventDefault();
                    return true;
                }
            }
        }`
          if(edited.split(original).length!==2)throw Error('Vditor table alignment shortcut adapter changed')
          edited=edited.replace(original,`if (matchHotKey("⇧⌘${key}", event)) {
            const selected=getSelection()?.rangeCount===1&&getSelection().getRangeAt(0);
            if(selected && cellElement.contains(selected.startContainer) &&
                cellElement.contains(selected.endContainer) && cellElement.closest("table")===tableElement){
                setTableAlign(tableElement, "${type}");
                if(vditor.currentMode === "wysiwyg")setSelectionFocus(selected);
                execAfterRender(vditor);
                if(vditor.currentMode === "wysiwyg")highlightToolbar(vditor);
            }
            event.preventDefault();
            return true;
        }`)
        }
        if(edited.split(indent).length!==2||edited.split(tabEnd).length!==2)throw Error('Vditor code/table keys adapter changed')
        const pMarker='const pText = String.raw', enterCell='range.insertNode(brElement);\n            range.setStartAfter(brElement);'
        if(edited.split(pMarker).length!==2||edited.split(enterCell).length!==2)throw Error('Vditor fence/table-Enter adapter changed')
        const tableFirstBody='cellElement.parentElement.parentElement.nextElementSibling.firstElementChild.firstElementChild;', lastBody='if (!trElement.nextElementSibling && cellElement.tagName === "TD") {'
        if(!edited.includes(lastBody)||!edited.includes(tableFirstBody))throw Error('Vditor header-only table navigation changed')
        // Only the Tab branch is transferred. The old previous-cell helper
        // is still the owner of Backspace and the rest of fixTable is unchanged.
        const tableTabStart='        if (event.key === "Tab") {\n            if (event.shiftKey) {'
        const tableTabStop='        const tableElement = cellElement.parentElement.parentElement.parentElement as HTMLTableElement;'
        expect(edited,tableTabStart);expect(edited,tableTabStop);expect(edited,tableFirstBody)
        const tabStart=edited.indexOf(tableTabStart),tabStop=edited.indexOf(tableTabStop,tabStart)
        const tableTab=edited.slice(tabStart,tabStop)
        if(tabStart<0||tabStop<=tabStart||!tableTab.includes(tabEnd)||!tableTab.includes('goPreviousCell(cellElement, range);'))throw Error('Vditor table Tab owner changed')
        const contextual=edit(edited).replace(lastBody,'if (!trElement.nextElementSibling && (cellElement.tagName === "TD" || !tableElement.tBodies[0]?.rows.length)) {')
          .replace('if (!cellElement.lastElementChild ||', 'if (!cellElement.contains(range.endContainer)){event.preventDefault();return true;}\n            if (!cellElement.lastElementChild ||')
          .replace(pMarker,`
        const opener=vditor.currentMode==="wysiwyg" && !event.shiftKey && plainFenceOpener(pElement);
        // Undo can leave a non-collapsed Range spanning only empty Text siblings.
        const tail=opener && pElement.contains(range.endContainer) && (range.collapsed || !range.toString()) && range.cloneRange();
        if(tail)tail.setEnd(pElement,pElement.childNodes.length);
        if(tail && !tail.toString()){
            const t=document.createElement("template"), marker=opener.match(/^\x60+/)[0];
            t.innerHTML=vditor.lute.Md2VditorDOM(opener+"\\n\\n"+marker);
            const block=t.content.firstElementChild, code=block?.querySelector("pre:first-child > code");
            if(block?.getAttribute("data-type")==="code-block" && code){
                pElement.replaceWith(block); code.parentElement.style.display="block";
                focusCodeStart(code);execAfterRender(vditor);event.preventDefault();return true;
            }
        }
        `+pMarker).replace(enterCell,`range.deleteContents();
            range.insertNode(brElement);
            const after=brElement.nextSibling;
            if(after?.nodeType===Node.TEXT_NODE) range.setStart(after,0);
            else range.setStartAfter(brElement);
            range.collapse(true);
            setSelectionFocus(range);`).value
        return result('import {decideRichCodeTab,applyRichCodeTab,plainFenceOpener,focusCodeStart} from "localmd:code-indent";\nimport {decideTableTab,applyTableTab} from "localmd:table-navigation";\nimport {decisionConsumes as consumeRichTab} from "localmd:edit-command";\n'+edit(contextual).replace(indent,indent+`
    if(event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && event.keyCode !== 229 && codeRenderElement.isContentEditable){
        const decision=decideRichCodeTab(codeRenderElement,range,event.shiftKey);
        if(consumeRichTab(decision)){
            if(decision.kind==="mutation"){applyRichCodeTab(decision.plan);execAfterRender(vditor);}
            event.preventDefault();
            return true;
        }
    }`).replace(tableTab,`        if (event.key === "Tab") {
            const decision=decideTableTab(cellElement,range,event);
            if(consumeRichTab(decision)){
                if(decision.kind==="navigation"||decision.kind==="mutation"){
                    const target=applyTableTab(decision.plan);
                    if(decision.kind==="mutation")execAfterRender(vditor);
                    if(target){range.selectNodeContents(target);setSelectionFocus(range);}
                }
                event.preventDefault();
                return true;
            }
        }

`).value)

      }
      if (file === 'constants') return result(edit(original).replace(/https:\/\/unpkg.com\/vditor@[^'"\s]+?\}/, '/offline').value)
      if (file === 'function') return result(edit(original).replace(/return Function\(.*$/m, 'return JSON.parse(text);').value)
      if (file === 'getMarkdown') {
        // Vditor adds an implicit final LF in split mode. Read the native textarea instead.
        return result(edit(original).replace(/return code160to32\(.*vditor.sv.element.value.*;/, 'return vditor.sv.element.value;').value)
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
audit.finish()
if(dmpLoads!==1)throw Error('Expected exactly one pinned DMP target')
const parts = await Promise.all(['lute/lute.min', 'icons/ant', 'i18n/zh_CN'].map(name => read(root + '/dist/js/' + name + '.js')))
const luteLicense = await read('editor/third-party/lute-1.7.6/LICENSE')
parts[0] = '/* Lute 1.7.6 (c) 2019-present, b3log.org; Mulan PSL v2.\n' + luteLicense.replaceAll('*/', '* /') + '\n*/\n' + patchLuteRichFidelity(patchLuteAutolink(parts[0]))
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
const css = (await Promise.all([read(root + '/dist/index.css'), read(root + '/dist/css/content-theme/light.css'), read(highlight + '/styles/github.min.css'), read('shared/visual-tokens.css'), read('editor/sandbox.css'), read('editor/outline.css'), read('editor/folds.css'), read('editor/native-popovers.css'), read('editor/table-columns.css'), read('shared/uiHints.css')])).join('\n')
const csp = "default-src 'none'; script-src '" + hash + "'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'"
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="' + csp + '"><style>' + css + '</style></head>' +
  '<body><div id="guard" hidden></div><div id="editor"></div><script>' + js + '</script></body></html>'
// Candidate builds can be verified without touching an editor in use.
const outDir = resolve(process.env.LOCALMD_EDITOR_OUT_DIR || 'dist/web')
await mkdir(outDir, {recursive:true})
await writeFile(resolve(outDir, 'editor.html'), html)
await writeFile(resolve(outDir, 'editor.sha256'), hash)
console.log('Vditor ' + version + ' 已离线打包，沙箱脚本摘要 ' + hash)
