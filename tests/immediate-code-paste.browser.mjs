// IR code paste must preserve selected literal input and every unselected byte.
// Real isolated Chrome clipboard, mouse/keyboard selection; no personal notes or clipboard.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const build = process.env.LOCALMD_RELEASE_ROOT || process.cwd(), repo = process.env.LOCALMD_QA_DEPS || process.cwd(), out = process.env.LOCALMD_QA_EVIDENCE;
const req = createRequire(path.join(repo, 'package.json'));
const { chromium } = req('playwright');
// Backend modules need their installed dependencies. Compare every released file to the
// checkout counterpart before importing; static Web assets are served from build.
async function identical(dir) { for (const item of await fs.readdir(path.join(build, dir), { withFileTypes: true })) {
    const rel = path.join(dir, item.name);
    if (item.isDirectory())
        await identical(rel);
    else {
        const file = await fs.readFile(path.join(build, rel));
        assert.deepEqual(await fs.readFile(path.join(repo, rel)), file, 'released backend differs: ' + rel);
    }
} }
if (build !== repo)
    await identical('dist/server');
const { loadConfig } = await import(pathToFileURL(path.join(repo, 'dist/server/config.js')));
const { createServer } = await import(pathToFileURL(path.join(repo, 'dist/server/server.js')));
const fixture = await fs.mkdtemp(path.join(tmpdir(), 'LocalMD-r1-cross-paste-'));
const root = path.join(fixture, 'notes');
const tick = String.fromCharCode(96), F = tick.repeat(3), marker = tick + 'lmd:toggle' + tick;
const eol = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n'));
const decode = b => b.toString('utf8').replace(/^\ufeff/, '').replaceAll('\r\n', '\n');
const head = '# Cross-line acceptance\n\nUPSTREAM_PARAGRAPH stays exactly.\n\n';
const tail = '\n\n## Downstream section\n\nDOWNSTREAM_PARAGRAPH remains.\n\nEND_OF_DOCUMENT.\n';
const entries = [
    { kind: 'quote', block: '> QUOTE_BEFORE\n>\n> KEEP_L MASK_A\n> MASK_B KEEP_R\n>\n> QUOTE_AFTER', checks: ['QUOTE_BEFORE', 'QUOTE_AFTER'], selector: 'blockquote', multiline: 'NEW_ONE\nNEW_TWO' },
    { kind: 'fold', block: '- ' + marker + ' OUTER_FOLD\n  - ' + marker + ' INNER_FOLD\n    - KEEP_L MASK_A\n    - MASK_B KEEP_R\n    - NESTED_NEIGHBOR\n  - OUTER_SIBLING\n\nLAST_FOLD_SIBLING', checks: ['OUTER_FOLD', 'INNER_FOLD', 'NESTED_NEIGHBOR', 'OUTER_SIBLING', 'LAST_FOLD_SIBLING'], selector: 'li[data-lmd-fold]', multiline: 'NEW_ONE\nNEW_TWO' },
    { kind: 'cell', block: '| H | J | K |\n| - | - | - |\n| KEEP_L MASK_A<br />MASK_B KEEP_R | CELL_NEIGHBOR | CELL_THIRD |\n| NEXT_ROW | NEXT_NEIGHBOR | FINAL_CELL |', checks: ['CELL_NEIGHBOR', 'CELL_THIRD', 'NEXT_ROW', 'NEXT_NEIGHBOR', 'FINAL_CELL'], selector: 'tbody td', multiline: 'NEW_ONE\nNEW_TWO' },
    { kind: 'fence', block: F + 'text\nCODE_BEFORE\nKEEP_L MASK_A\nMASK_B KEEP_R\nNEXT_CODE_LINE\n' + F, checks: ['CODE_BEFORE', 'NEXT_CODE_LINE'], selector: '[data-type=code-block] pre:not([data-render]) code', multiline: 'NEW_ONE\nNEW_TWO\nNEW_THREE' },
    { kind: 'cross-code', block: 'KEEP_L ' + tick + 'PREFIX MASK_A' + tick + ' end of first line.\n\nMASK_B KEEP_R\n\nCROSS_NEXT', checks: ['CROSS_NEXT', 'PREFIX'], selector: null, multiline: 'NEW_ONE\nNEW_TWO' },
    { kind: 'inline-paragraph', block: 'KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R', checks: [], selector: null, multiline: '中👩🏽‍💻\n日e\u0301', start: 'MASK_A', end: 'MASK_A', onlyIR: true },
    { kind: 'inline-quote', block: '> QUOTE_BEFORE\n>\n> KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R\n>\n> QUOTE_AFTER', checks: ['QUOTE_BEFORE', 'QUOTE_AFTER'], selector: null, multiline: '中👩🏽‍💻\n日e\u0301', start: 'MASK_A', end: 'MASK_A', onlyIR: true },
    { kind: 'inline-list', block: '- LIST_BEFORE\n- KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R\n- LIST_AFTER', checks: ['LIST_BEFORE', 'LIST_AFTER'], selector: null, multiline: '中👩🏽‍💻\n日e\u0301', start: 'MASK_A', end: 'MASK_A', onlyIR: true },
    { kind: 'inline-table', block: '| H | J |\n| - | - |\n| KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R | CELL_NEIGHBOR |', checks: ['CELL_NEIGHBOR'], selector: null, multiline: '中👩🏽‍💻\n日e\u0301', start: 'MASK_A', end: 'MASK_A', onlyIR: true },
    { kind: 'fence-collision', block: F + 'text\nCODE_BEFORE\nKEEP_L MASK_A\nMASK_B KEEP_R\nNEXT_CODE_LINE\n' + F, checks: ['CODE_BEFORE', 'NEXT_CODE_LINE'], selector: null, multiline: 'NEW_ONE\n' + F + '\nNEW_THREE', onlyIR: true },
    { kind: 'fence-tilde', block: '~~~text\nCODE_BEFORE\nKEEP_L MASK_A\nMASK_B KEEP_R\nNEXT_CODE_LINE\n~~~', checks: ['CODE_BEFORE', 'NEXT_CODE_LINE'], selector: null, multiline: 'NEW_ONE\n~~~\nNEW_THREE', onlyIR: true },
    { kind: 'inline-literal', block: 'KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R', checks: [], selector: null, multiline: 'A\u200bB', start: 'MASK_A', end: 'MASK_A', onlyIR: true, expectProtection: true },
    { kind: 'fold-inline', block: '- ' + marker + ' OUTER_FOLD\n  - ' + marker + ' INNER_FOLD\n    - KEEP_L ' + tick + 'MASK_A' + tick + ' KEEP_R\n    - NESTED_NEIGHBOR\n  - OUTER_SIBLING', checks: ['OUTER_FOLD', 'INNER_FOLD', 'NESTED_NEIGHBOR', 'OUTER_SIBLING'], selector: 'li[data-lmd-fold] code:not([data-lmd-toggle-marker])', multiline: '中👩🏽‍💻\n日e\u0301', start: 'MASK_A', end: 'MASK_A' }
];
const cases = [];
for (const ent of entries)
    for (const mode of ent.onlyIR ? ['ir'] : ['wysiwyg', 'ir'])
        cases.push({ ...ent, mode, id: ent.kind + '-' + (mode === 'ir' ? 'ir' : 'wy') });
// A preview and its editable PRE contain the same literal but different DOM
// nodes. A trusted drag must survive the click emitted after mouseup, without
// falling back to Shift+Arrow. The emoji and numeric literal cross highlighted token spans.
const fenceDrag = [];
for (const mode of ['wysiwyg','ir']) for (const direction of ['forward','reverse'])
    for (const state of ['preview','source','adjacent','leading']) {
        const id = ['pointer-fence',mode,direction,state].join('-');
        const c = { kind:'fence-pointer', id, mode, direction, state,
            block:F+'js\nCODE_BEFORE\nKEEP_L MASK_A + 42 + "\u{1F9E9}"\nMASK_B KEEP_R\nNEXT_CODE_LINE\n'+F,
            checks:['CODE_BEFORE','NEXT_CODE_LINE'], multiline:'NEW_ONE\nNEW_TWO',
            start:state==='leading'?'UPSTREAM_PARAGRAPH':'MASK_A', end:state==='adjacent'?'Downstream section':'MASK_B' };
        cases.push(c);fenceDrag.push(id);
    }
const chosen = process.argv[2] === '--all' ? [] : process.argv.length > 2 ? process.argv.slice(2) : ['fence-ir', 'fold-inline-ir', 'inline-paragraph-ir', 'inline-quote-ir', 'inline-list-ir', 'inline-table-ir', 'fence-collision-ir', 'fence-tilde-ir', 'inline-literal-ir', ...fenceDrag];
const report = { title: 'R1 additional cross-structure editing', releaseEditor: createHash('sha256').update(await fs.readFile(path.join(build, 'dist/web/editor.html'))).digest('hex'), cases: [], external: 0, pageErrors: [], started: new Date().toISOString() };
let service, browser, ctx;
const checkDisk = (rec, data, raw, expected, stage) => { assert.deepEqual(data.subarray(0, 3), Buffer.from([239, 187, 191]), stage + ' no BOM'); assert.ok(!/(^|[^\r])\n/.test(data.toString('utf8')), stage + ' changed CRLF'); const value = decode(data); assert.ok(value.includes(head) && value.endsWith(tail), stage + ' changed exterior original paragraphs'); for (const v of expected)
    assert.equal(value.split(v).length - 1, 1, stage + ' missing or duplicated ' + v); rec[stage] = value; return value; };
try {
    await fs.mkdir(root);
    for (const c of cases)
        await fs.writeFile(path.join(root, c.id + '.md'), eol(head + c.block + tail));
    process.chdir(build);
    const cfg = loadConfig(path.join(build, 'localmd.example.yaml'));
    cfg.roots = [{ id: 'qa', path: root, access: 'edit' }];
    cfg.storage.stateDir = path.join(fixture, 'state');
    cfg.storage.imageDir = path.join(fixture, 'images');
    cfg.lan.sharesFile = path.join(fixture, 'shares.yaml');
    cfg.logging.enabled = false;
    cfg.plantuml.enabled = false;
    cfg.save.mode = 'manual';
    cfg.ui.mode = 'wysiwyg';
    const port = net.createServer();
    await new Promise((ok, bad) => port.once('error', bad).listen(0, '127.0.0.1', ok));
    cfg.server.port = port.address().port;
    await new Promise(ok => port.close(ok));
    service = await createServer(cfg);
    await service.app.listen({ port: cfg.server.port, host: '127.0.0.1' });
    report.port = cfg.server.port;
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] });
    report.chrome = browser.version();
    const cdp = await browser.newBrowserCDPSession();
    assert.match((await cdp.send('Browser.getVersion')).userAgent, /HeadlessChrome/);
    await cdp.detach();
    ctx = await browser.newContext({ viewport: { width: 1400, height: 960 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: service.origin });
    await ctx.route(u => /^https?:/.test(u.href) && u.origin !== service.origin, r => { report.external++; return r.abort(); });
    for (const c of cases.filter(x => !chosen.length || chosen.includes(x.id))) {
        const rec = { id: c.id };
        let p;
        try {
            p = await ctx.newPage();
            p.setDefaultTimeout(5000);
            p.on('pageerror', e => report.pageErrors.push({ id: c.id, msg: e.message.slice(0, 250) }));
            const file = path.join(root, c.id + '.md'), raw = head + c.block + tail;
            await p.addInitScript(() => { if (window === parent)
                return; window.QAREC = []; for (const name of ['keydown', 'input', 'beforeinput', 'copy', 'paste', 'pointerdown', 'pointerup'])
                addEventListener(name, e => { const s = getSelection(); if (name === 'keydown' && e.key === 'Control')
                    return; window.QAREC.push({ name, trusted: e.isTrusted, key: e.key || '', target: e.target?.nodeName, data: e.type === 'paste' ? e.clipboardData?.getData('text/plain') : e.data, selected: s?.toString().slice(0, 150) }); }, true); });
            await p.goto(service.ticket());
            const ready = () => p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
            await ready();
            const frame = () => p.frames().find(f => f.url().includes('/editor.html'));
            const fin = () => p.frameLocator('iframe.lmd-editor');
            const switchMode = async (m) => { await p.getByRole('button', { name: { wysiwyg: '所见即所得', ir: '即时渲染', sv: '分屏预览' }[m], exact: true }).click(); await fin().locator('html[data-mode=' + m + ']').waitFor({ state: 'attached' }); await ready(); };
            await p.keyboard.press('Control+k');
            await p.getByRole('combobox').first().fill(c.id + '.md');
            await p.getByRole('option').filter({ has: p.getByText(c.id + '.md', { exact: true }) }).first().click();
            await p.waitForFunction(v => document.title === v, c.id);
            await ready();
            await switchMode(c.mode);
            const allow = async () => { const x = p.getByRole('button', { name: '允许转换', exact: true }); if (await x.isVisible())
                await x.click(); const y = fin().getByRole('button', { name: '允许转换', exact: true }); if (await y.isVisible())
                await y.click(); };
            await allow();
            const pane = () => fin().locator('.vditor-' + c.mode + '>.vditor-reset:visible');
            await pane().getByText('KEEP_L', { exact: false }).last().waitFor({ state: 'attached' });
            if (c.kind.startsWith('fold')) {
                for (const label of ['OUTER_FOLD', 'INNER_FOLD']) {
                    const exp = fin().getByRole('button', { name: '展开：' + label, exact: true });
                    if (await exp.isVisible())
                        await exp.click();
                    await fin().getByRole('button', { name: '折叠：' + label, exact: true }).waitFor();
                }
            }
            if (c.kind.startsWith('fence') && !c.state) {
                const codeBlock = pane().locator('[data-type=code-block]').first();
                const source = codeBlock.locator('pre:not([data-render]) code:visible').first();
                if (!await source.isVisible()) {
                    const rendered = codeBlock.getByText('MASK_A', { exact: false }).filter({ visible: true }).last();
                    await rendered.click();
                }
                await source.waitFor({ state: 'visible' });
            }
            if (c.state) {
                const block = pane().locator('[data-type=code-block]').first();
                const preview = block.locator('.vditor-wysiwyg__preview,.vditor-ir__preview').first();
                await preview.waitFor();
                await preview.locator('code span').first().waitFor({state:'attached'});
                if (c.state === 'source') await preview.locator('code').click();
            }
            const glyph = async (needle, right) => {
                const active = pane(), host = await p.locator('iframe.lmd-editor').boundingBox();
                const pos = await active.evaluate((el, { needle, right, hitTest }) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while (n = w.nextNode()) {
                    const i = n.data.indexOf(needle);
                    if (i < 0 || !n.parentElement?.closest('[contenteditable=true]'))
                        continue;
                    const j = right ? i + needle.length - 1 : i;
                    const r = document.createRange();
                    r.setStart(n, j);
                    r.setEnd(n, j + 1);
                    const b = r.getBoundingClientRect();
                    if (!b.width || !b.height || b.x < 0 || b.y < 0 || b.y >= innerHeight || (hitTest && !n.parentElement.contains(document.elementFromPoint(b.x+b.width*.5,b.y+b.height*.5))))
                        continue;
                    return [b.x + b.width * (right ? .8 : .2), b.y + b.height * .5, n.parentElement.outerHTML.slice(0, 130), !!n.parentElement.closest('.vditor-wysiwyg__preview,.vditor-ir__preview')];
                } throw Error('no visible text point: ' + needle); }, { needle, right, hitTest: !!c.state });
                return [host.x + pos[0], host.y + pos[1], pos[2], pos[3]];
            };
            const start = c.start || 'MASK_A', end = c.end || 'MASK_B';
            const a = await glyph(start, false), b = await glyph(end, true);
            rec.points = [a, b];
            if(c.state) assert.equal((c.state==='leading'?b:a)[3],c.state !== 'source','drag starts on the intended preview/source surface');
            // Exercise reverse-drag in IR as well as normal forward-drag.
            const points = (c.direction ? c.direction === 'reverse' : c.mode === 'ir') ? [b, a] : [a, b];
            await p.mouse.move(...points[0].slice(0, 2));
            await p.mouse.down();
            try {
                await p.mouse.move(...points[1].slice(0, 2), { steps: 14 });
            }
            finally {
                await p.mouse.up();
            }
            if (!c.state && c.kind.startsWith('fence') && c.mode === 'ir' && !await frame().evaluate(() => getSelection().toString())) {
                // IR reveals a native source PRE after focusing the rendered preview.
                // Place the real mouse on its first selected glyph, then extend with
                // the actual keyboard rather than injecting a Range into the editor.
                const point = await glyph(start, false);
                await p.mouse.click(...point.slice(0, 2));
                rec.initialCaret = await frame().evaluate(() => { const s = getSelection(); return { text: s.anchorNode?.textContent, off: s.anchorOffset, node: s.anchorNode?.nodeName }; });
                for (let i = 0; i < start.length + 1 + end.length; i++)
                    await p.keyboard.press('Shift+ArrowRight');
                rec.keyboardSelection = true;
            }
            rec.selection = await frame().evaluate(() => { const s = getSelection(); return { text: s.toString(), start: s.getRangeAt(0).startContainer.parentElement?.outerHTML.slice(0, 200), end: s.getRangeAt(0).endContainer.parentElement?.outerHTML.slice(0, 200) }; });
            assert.ok(rec.selection.text.startsWith(start) && rec.selection.text.endsWith(end), 'mouse drag did not select exact endpoints ' + JSON.stringify(rec.selection));
            if(c.state) {
                const reversed = await frame().evaluate(()=>{const s=getSelection(),r=document.createRange();r.setStart(s.anchorNode,s.anchorOffset);r.setEnd(s.focusNode,s.focusOffset);return r.collapsed});
                assert.equal(reversed,c.direction==='reverse','selection direction changed on mouseup');
            }
            if(c.state==='adjacent'||c.state==='leading'){
                // Native block boundaries may serialize as Markdown on copy.
                await p.keyboard.press('Control+c');
                rec.copy=await p.evaluate(()=>navigator.clipboard.readText());
                assert.equal(rec.copy.replaceAll('\r\n','\n'),rec.selection.text,'clipboard differs from the visible selection');
                const within=c.state==='adjacent'?['MASK_A','MASK_B','NEXT_CODE_LINE','Downstream section']:['UPSTREAM_PARAGRAPH','CODE_BEFORE','MASK_A','MASK_B'];
                const outside=c.state==='adjacent'?['CODE_BEFORE','END_OF_DOCUMENT']:['NEXT_CODE_LINE','Downstream section','END_OF_DOCUMENT'];
                for(const t of within) assert.ok(rec.copy.includes(t),'missing selected token '+t);
                for(const t of outside) assert.ok(!rec.copy.includes(t),'copied unselected token '+t);
                assert.deepEqual(await fs.readFile(file),eol(raw));
                const tip=fin().locator('.vditor-tip:visible');
                for(const key of ['Control+v','Control+x','Backspace','Delete','Enter','Shift+Enter','Tab','Shift+Tab']){
                    await p.keyboard.press(key);
                    await tip.filter({hasText:'选区跨越代码块边界'}).waitFor();
                    assert.equal(await frame().evaluate(()=>getSelection().toString()),rec.selection.text,'unsafe operation altered selection: '+key);
                }
                await switchMode('sv');
                assert.equal(await fin().locator('textarea.vditor-sv:visible').inputValue(),raw,'mixed edit mutated the live document');
                assert.deepEqual(await fs.readFile(file),eol(raw),'mixed edit changed original bytes');
                rec.pass=true;rec.status='mixed-copy-and-mutation-protection';continue;
            }
            assert.ok(!/KEEP_L|KEEP_R|NEIGHBOR|UPSTREAM|DOWNSTREAM/.test(rec.selection.text), 'selection includes protected sentinel');
            await p.keyboard.press('Control+c');
            rec.copy = await p.evaluate(() => navigator.clipboard.readText());
            if(c.state) assert.equal(rec.copy.replaceAll('\r\n','\n'), 'MASK_A + 42 + "\u{1F9E9}"\nMASK_B','Ctrl+C literal differs from selection');
            assert.ok(rec.copy.includes(start) && rec.copy.includes(end), 'copy omitted selection endpoint');
            assert.ok(!/KEEP_L|KEEP_R|NEIGHBOR|UPSTREAM|DOWNSTREAM/.test(rec.copy), 'copy included unselected text');
            const puts = [];
            p.on('response', r => { if (r.request().method() === 'PUT' && r.url().endsWith('/content'))
                puts.push(r.status()); });
            await p.evaluate(v => navigator.clipboard.writeText(v), c.multiline);
            await p.keyboard.press('Control+v');
            await p.waitForTimeout(170);
            const events = await frame().evaluate(() => window.QAREC);
            rec.events = events.slice(-9);
            const nativePaste = events.findLast(e => e.name === 'paste' && e.trusted && e.data?.replaceAll('\r\n', '\n') === c.multiline);
            assert.ok(nativePaste, 'did not deliver real paste');
            assert.equal(nativePaste.selected, rec.selection.text.slice(0, 150), 'copy changed original selection before paste');
            rec.tip = await fin().locator('.vditor-tip:visible').allTextContents();
            const protectedPaste = rec.tip.some(s => /未更改原文|未改动原文/.test(s));
            const save = async () => { const btn = p.getByRole('button', { name: /^保存原文件/ }).first(); await btn.waitFor(); await p.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(b => b.getAttribute('aria-label')?.startsWith('保存原文件') && !b.disabled), null, { timeout: 4000 }); await Promise.all([p.waitForResponse(v => v.request().method() === 'PUT' && v.url().endsWith('/content') && v.ok(), { timeout: 4500 }), p.keyboard.press('Control+s')]); return fs.readFile(file); };
            if (c.expectProtection)
                assert.ok(protectedPaste, 'unsafe literal paste was not refused');
            if (protectedPaste) {
                assert.deepEqual(puts, []);
                assert.deepEqual(await fs.readFile(file), eol(raw));
                await switchMode('sv');
                assert.equal(await fin().locator('textarea.vditor-sv:visible').inputValue(), raw);
                rec.status = 'protected-no-data-loss';
                rec.pass = true;
                continue;
            }
            rec.modified = await pane().evaluate(el => el.innerText);
            const post = await save();
            const decoded = decode(post);
            rec.savedBeforeAssertions = decoded;
            const expected = [...c.checks, 'KEEP_L', 'KEEP_R'];
            // Every pasted distinct content chunk is present once, and untouched text stays.
            let value = checkDisk(rec, post, raw, expected, 'firstSource');
            for (const part of c.multiline.split('\n').filter(t => t !== F && t !== '~~~')) {
                assert.equal(value.split(part).length - 1, 1, 'pasted text missing or duplicated ' + part);
            }
            assert.ok(!value.includes('MASK_A') && !value.includes('MASK_B'), 'selected content survived after paste');
            if (c.kind.startsWith('fence'))
                assert.ok(value.includes('KEEP_L ' + c.multiline + ' KEEP_R\nNEXT_CODE_LINE'), 'fenced source changed intended multiline placement');
            if (c.kind.includes('inline')) {
                const intended = 'KEEP_L ' + tick + c.multiline.replaceAll('\n', ' ') + tick + ' KEEP_R';
                assert.ok(value.includes(intended), 'inline code was split or its Markdown delimiters no longer match');
            }
            if (c.kind === 'cell') {
                const cellText = await pane().locator('tbody tr').first().locator('td').first().innerText();
                rec.cellText = cellText;
                assert.ok(cellText.includes('NEW_ONE\nNEW_TWO'), 'multiline table visual plaintext changed');
                assert.equal(await pane().locator('tbody tr').first().locator('td').count(), 3);
            }
            // Undo and redo in the editor after first save, not on a fresh instance.
            await p.keyboard.press('Control+z');
            await p.waitForTimeout(160);
            const undone = await save();
            rec.undoSource = decode(undone);
            assert.deepEqual(undone, eol(raw), 'undo did not restore the original bytes');
            await p.keyboard.press('Control+y');
            await p.waitForTimeout(155);
            const redone = await save();
            assert.deepEqual(redone, post, 'redo did not restore first saved bytes');
            await switchMode('sv');
            assert.equal(await fin().locator('textarea.vditor-sv:visible').inputValue(), value);
            await p.reload();
            await ready();
            await switchMode(c.mode);
            await ready();
            const rr = pane();
            if (c.kind.includes('inline')) {
                const actual = await rr.locator('code').allTextContents();
                rec.reopenedCodes = actual;
                assert.ok(actual.some(t => t === c.multiline.replaceAll('\n', ' ') || t === '\u200b' + c.multiline.replaceAll('\n', ' ')), 'inline code missing after reopen');
            }
            ;
            for (const s of expected) {
                await rr.getByText(s, { exact: false }).filter({ visible: true }).first().waitFor({ state: 'attached' });
                assert.ok((await rr.textContent()).includes(s));
            }
            await switchMode('sv');
            assert.equal(await fin().locator('textarea.vditor-sv:visible').inputValue(), value);
            assert.deepEqual(puts, [200, 200, 200]);
            rec.puts = puts;
            rec.status = 'edit-undo-redo-reopen';
            rec.pass = true;
        }
        catch (e) {
            rec.error = e.message.slice(0, 750);
            if (p)
                try {
                    rec.last = await p.frames().find(f => f.url().includes('/editor.html')).evaluate(() => ({ text: document.body.innerText.slice(0, 1200), events: window.QAREC?.slice(-12) }));
                }
                catch { }
        }
        finally {
            await p?.close().catch(() => { });
            report.cases.push(rec);
            console.log(JSON.stringify({ id: rec.id, pass: rec.pass, status: rec.status, error: rec.error }));
            if (out)
                await fs.writeFile(out, JSON.stringify(report, null, 2));
        }
    }
}
finally {
    await ctx?.close().catch(() => { });
    await browser?.close().catch(() => { });
    await service?.close().catch(() => { });
    report.finished = new Date().toISOString();
    if (out)
        await fs.writeFile(out, JSON.stringify(report, null, 2));
    if (path.dirname(fixture) === tmpdir() && path.basename(fixture).startsWith('LocalMD-r1-cross-paste-'))
        await fs.rm(fixture, { recursive: true, force: true });
}
assert.equal(report.cases.length, chosen.length || cases.length);
assert.deepEqual(report.pageErrors, []);
assert.equal(report.external, 0);
if (report.cases.some(c => !c.pass))
    process.exitCode = 1;
