// LocalMD smart prose keyboard: native key events + deterministic DOM caret placement.
// Run after npm run build in the supported Windows checkout; loopback fixtures only.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { loadConfig } from '../dist/server/config.js';
import { createServer } from '../dist/server/server.js';
const modes = { wysiwyg: '所见即所得', ir: '即时渲染', sv: '分屏预览' }, PRE = 'START_KEEP.\n\n', POST = '\n\nTAIL_KEEP.\n';
const bytes = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n')), decode = b => b.toString('utf8').replace(/^\ufeff/, '').replaceAll('\r\n', '\n');
const all = [], rich = ['wysiwyg', 'ir'], every = [...rich, 'sv'];
function test(id, body, token, at, keys, expected, ms = every, extra = {}) { for (const mode of ms)
    all.push({ id: id + '-' + mode, mode, body, token, at, keys, expected: typeof expected === 'function' ? expected(mode) : expected, ...extra }); }
// All cases preserve both adjacent paragraphs, BOM, CRLF and the original
// number of authored IDs. WYS splits a middle heading into two headings;
// IR keeps the Markdown suffix as text. Do not harmonize these by dropping IDs.
test('anchor-end', '## ALPHA {anchor-qa}', 'ALPHA', 5, ['Enter', 'text:X'], '## ALPHA {anchor-qa}\n\nX', rich);
test('anchor-mid', '## ALPHABRAVO {anchor-qa}', 'ALPHABRAVO', 5, ['Enter'], m => '## ALPHA {anchor-qa}\n\n' + (m === 'ir' ? '' : '## ') + 'BRAVO', rich);
test('anchor-back', '## ALPHABRAVO {anchor-qa}', 'ALPHABRAVO', 5, ['Backspace'], '## ALPHBRAVO {anchor-qa}', every);
test('anchor-start', '## ALPHA {anchor-qa}', 'ALPHA', 0, ['Enter', 'text:X'], '## XALPHA {anchor-qa}', rich);
test('anchor-duplicate', '## ALPHABRAVO {anchor-qa}\n\n## OTHER {anchor-qa}', 'ALPHABRAVO', 5, ['Enter'], m => '## ALPHA {anchor-qa}\n\n' + (m === 'wysiwyg' ? '## ' : '') + 'BRAVO\n\n## OTHER {anchor-qa}', rich);
test('anchor-quoted', '> ## ALPHABRAVO {anchor-qa}', 'ALPHABRAVO', 5, ['Enter'], m => '> ## ALPHA {anchor-qa}\n>\n> ' + (m === 'wysiwyg' ? '## ' : '') + 'BRAVO', rich);
test('anchor-formatted', '## **ALPHABRAVO** {anchor-qa}', 'ALPHABRAVO', 5, ['Enter', 'text:X'], m => '## **ALPHA** {anchor-qa}\n\n' + (m === 'wysiwyg' ? '## **XBRAVO**' : 'X**BRAVO**'), rich);
test('anchor-tail-neighbor', '## ALPHABRAVO {anchor-qa}\n\n## OTHER {different-id}', 'ALPHABRAVO', 5, ['Enter', 'text:X'], m => '## ALPHA {anchor-qa}\n\n' + (m === 'wysiwyg' ? '## ' : '') + 'XBRAVO\n\n## OTHER {different-id}', rich);
test('anchor-hsix', '###### ALPHABRAVO {anchor-qa}', 'ALPHABRAVO', 5, ['Enter'], m => m === 'ir' ? '###### ALPHA {anchor-qa}\n\nBRAVO' : '###### ALPHA {anchor-qa}\n\n###### BRAVO', rich);
test('h6-rich-end', '###### **ALPHA** {anchor-qa}', 'ALPHA', 5, ['Enter', 'text:X'], '###### **ALPHA** {anchor-qa}\n\nX', rich);

// A real local image must be decoded in the iframe before this boundary can
// count as tested. Unsupported or broken image placeholders are not evidence.
test('heading-image-prefix', '## ![ICON](sample.png)BRAVO {anchor-qa}', 'BRAVO', 0, ['Enter'], m => '## ![ICON](sample.png) {anchor-qa}\n\n' + (m === 'ir' ? '' : '## ') + 'BRAVO', rich);
test('heading-image-tail', '###### **ALPHA**![ICON](sample.png)BRAVO {anchor-qa}', 'ALPHA', 5, ['Enter','text:X'], m => '###### **ALPHA** {anchor-qa}\n\n' + (m === 'ir' ? '' : '###### ') + 'X![ICON](sample.png)BRAVO', rich);
test('heading-image-only-sibling', '## ![ICON](sample.png "tip") {anchor-qa}\n\nORDINARY', 'ORDINARY', 8, ['text:X'], '## ![ICON](sample.png "tip") {anchor-qa}\n\nORDINARYX', rich);
test('heading-image-only-two', '## ![A](sample.png)![B](sample.png) {anchor-qa}\n\nORDINARY', 'ORDINARY', 8, ['text:X'], '## ![A](sample.png)![B](sample.png) {anchor-qa}\n\nORDINARYX', rich);
const selected = all.filter(c => !process.argv[2] || new RegExp(process.argv[2]).test(c.id));
const out = process.env.QA_EVIDENCE;
assert(selected.length);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'localmd-smart-prose-')), notes = path.join(tmp, 'notes');
const report = { createdAt: new Date().toISOString(), platform: process.platform, tests: [], issues: [], external: [] };
let svc, browser, ctx;
try {
    await fs.mkdir(notes);
    if(selected.some(c=>c.id.startsWith('heading-image-'))){
        const {default: sharp} = await import('sharp');
        await fs.writeFile(path.join(notes,'sample.png'),await sharp({create:{width:12,height:6,channels:3,background:'#567'}}).png().toBuffer());
    }
    for (const c of selected)
        await fs.writeFile(path.join(notes, c.id + '.md'), bytes(PRE + c.body + POST));
    const cfg = loadConfig('localmd.example.yaml');
    cfg.roots = [{ id: 'qa', path: notes, access: 'edit' }];
    Object.assign(cfg.storage, { stateDir: path.join(tmp, 'state'), imageDir: path.join(tmp, 'images') });
    cfg.lan.sharesFile = path.join(tmp, 'shares.yaml');
    cfg.logging.enabled = false;
    cfg.plantuml.enabled = false;
    cfg.save.mode = 'manual';
    cfg.ui.mode = 'wysiwyg';
    cfg.server.port = await new Promise((r, j) => { const s = net.createServer().once('error', j).listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => r(n)); }); });
    assert.notEqual(cfg.server.port, 17680);
    svc = await createServer(cfg);
    await svc.app.listen({ host: '127.0.0.1', port: cfg.server.port });
    browser = await chromium.launch({ headless: true, ...(process.env.LOCALMD_BROWSER_EXECUTABLE ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE } : { channel: 'chrome' }) });
    report.browser = browser.version();
    ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route(u => /^https?:/.test(u.href) && u.origin !== svc.origin, r => { report.external.push(r.request().url()); return r.abort(); });
    await ctx.addInitScript(() => { if (window === parent)
        localStorage.setItem('localmd.ui.allowMarkdownConversion', 'true');
    else {
        window.proseEvents = [];
        for (const type of ['keydown', 'beforeinput', 'compositionstart', 'compositionend'])
            window.addEventListener(type, e => window.proseEvents.push({ type, key: e.key || e.inputType || '', trusted: e.isTrusted }), true);
    } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => report.issues.push(e.message));
    await page.goto(svc.ticket());
    const f = page.frameLocator('iframe.lmd-editor'), ready = async () => { await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor(); await f.locator('#editor:not(.locked)').waitFor(); }, frame = () => page.frames().find(fr => fr.url().includes('/editor.html'));
    await ready();
    const catalog = await page.evaluate(async () => await (await fetch('/api/catalog')).json());
    for (const c of selected) {
        const rec = { id: c.id, mode: c.mode, keys: c.keys, expected: c.expected };
        report.tests.push(rec);
        const file = path.join(notes, c.id + '.md');
        try {
            const entry = catalog.docs.find(d => d.path === c.id + '.md');
            assert(entry, 'fixture indexed');
            await page.goto(svc.origin + '/?doc=' + encodeURIComponent(entry.docId));
            await page.waitForFunction(id => document.title === id, c.id);
            await ready();
            await page.getByRole('button', { name: modes[c.mode], exact: true }).click();
            await f.locator('html[data-mode=' + c.mode + ']').waitFor({ state: 'attached' });
            await ready();
            const pane = f.locator(c.mode === 'sv' ? 'textarea.vditor-sv:visible' : '.vditor-' + c.mode + '>.vditor-reset:visible');
            if(c.id.startsWith('heading-image-')){
                const image=pane.locator('img[data-lmd-src="sample.png"][src^="blob:"]').first();
                await image.waitFor({state:'attached'});
                assert.equal(await image.evaluate(async e=>{await e.decode();return e.naturalWidth}),12);
            }
            await pane.focus();
            if (c.mode === 'sv')
                await pane.evaluate((e, { token, at }) => { let i = e.value.indexOf(token); if (i < 0)
                    throw Error('missing source token'); e.setSelectionRange(i + at, i + at); }, c);
            else {
                await pane.evaluate((e, { token, at }) => { const tw = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n; while (n = tw.nextNode()) {
                    let i = n.data.indexOf(token);
                    if (i < 0)
                        continue;
                    const r = new Range();
                    r.setStart(n, i);
                    r.setEnd(n, i + token.length);
                    if (!r.getBoundingClientRect().height)
                        continue;
                    getSelection().collapse(n, i + at);
                    return;
                } throw Error('missing rich token ' + token); }, c);
            }
            await frame().evaluate(() => { window.proseEvents = []; });
            const snap = () => pane.evaluate(e => { if (e instanceof HTMLTextAreaElement)
                return { offset: e.selectionStart, value: e.value.slice(Math.max(0, e.selectionStart - 20), e.selectionStart + 20) }; let s = getSelection(), n = s.anchorNode, el = n?.nodeType === 3 ? n.parentElement : n; return { tag: el?.tagName, offset: s.anchorOffset, block: el?.closest('[data-block]')?.outerHTML.slice(0, 450), text: n?.textContent?.slice(0, 100) }; });
            rec.before = await snap();
            for (const key of c.keys) {
                if (key.startsWith('text:'))
                    await page.keyboard.type(key.slice(5));
                else if (key.startsWith('ime:')) {
                    const cdp = await ctx.newCDPSession(page);
                    const word = key.slice(4);
                    try {
                        await cdp.send('Input.imeSetComposition', { text: word, selectionStart: word.length, selectionEnd: word.length });
                        await cdp.send('Input.insertText', { text: word });
                    }
                    finally {
                        await cdp.detach();
                    }
                }
                else
                    await page.keyboard.press(key);
            }
            await page.waitForTimeout(280);
            rec.after = await snap();
            rec.events = await frame().evaluate(() => window.proseEvents);
            // A successful Ctrl+S is an exact document receipt, not merely a
            // short wait followed by the previous version on disk. Keep the
            // existing edit/undo/redo assertions; never swallow a failed save.
            rec.saves = [];
            const target = svc.origin + '/api/docs/' + encodeURIComponent(entry.docId) + '/content';
            const save = async (stage, expected) => {
                assert.equal(typeof expected, 'string');
                const began = performance.now(), receipt = {stage, expected, requests: []};
                rec.saves.push(receipt);
                const observe = req => {
                    if (req.method() !== 'PUT' || !new URL(req.url()).pathname.endsWith('/content')) return;
                    let text;
                    try { text = req.postDataJSON()?.text; } catch { /* recorded as missing and asserted below */ }
                    receipt.requests.push({url:req.url(), text, ms:Math.round(performance.now()-began)});
                };
                page.on('request', observe);
                try {
                    const done = page.waitForResponse(r => r.request().method() === 'PUT' && r.url() === target, {timeout:15000});
                    const [response] = await Promise.all([done, page.keyboard.press('Control+s')]);
                    receipt.status = response.status();
                    receipt.responseMs = Math.round(performance.now()-began);
                    receipt.payload = response.request().postDataJSON()?.text;
                    assert.equal(receipt.status, 200, stage + ' content PUT failed');
                    assert.equal(receipt.payload, expected, stage + ' content PUT payload');
                    assert.equal(await response.finished(), null, stage + ' response did not complete');
                    const committed = await response.json();
                    assert.equal(typeof committed.baseRev, 'string', stage + ' missing commit revision');
                    receipt.finishedMs = Math.round(performance.now()-began);
                    assert.equal(receipt.requests.length, 1, stage + ' unexpected content PUT count');
                    assert.equal(receipt.requests[0].url, target);
                    const result = await fs.readFile(file);
                    receipt.diskMs = Math.round(performance.now()-began);
                    receipt.disk = decode(result);
                    assert.deepEqual(result, bytes(expected), stage + ' exact disk bytes after completed PUT');
                    return result;
                } finally { page.off('request', observe); }
            };
            const result = await save('edit',PRE+c.expected+POST), actual = decode(result);
            assert(actual.startsWith(PRE) && actual.endsWith(POST), 'neighbor corruption ' + JSON.stringify(actual));
            assert(bytes(actual).equals(result), 'BOM/CRLF changed');
            rec.actual = actual.slice(PRE.length, -POST.length);
            assert.ok(rec.events.some(e => e.trusted), 'must be real Chromium event');
            if (c.expected !== undefined)
                assert.equal(rec.actual, c.expected);
            if (c.id.startsWith('anchor-')) {
                assert.equal(rec.actual.match(/\{anchor-qa\}/g)?.length, c.id.startsWith('anchor-duplicate') ? 2 : 1, 'keep only authored anchor IDs');
                assert.ok(rec.actual.split('\n').some(s => /^(?:> )?#{1,6} /.test(s) && s.includes('{anchor-qa}')), 'anchor remains on a heading');
            }
            if (c.keys.length === 1 && !c.keys[0].startsWith('ime:') && rec.actual !== c.body) {
                await pane.focus();
                await page.keyboard.press('Control+z');
                await page.waitForTimeout(270);
                rec.undoCaret = await snap();
                rec.undo = decode(await save('undo',PRE+c.body+POST));
                assert.equal(rec.undo, PRE + c.body + POST);
                await page.keyboard.press('Control+y');
                await page.waitForTimeout(270);
                rec.redoCaret = await snap();
                rec.redo = decode(await save('redo',actual));
                assert.equal(rec.redo, actual);
                if (c.id.startsWith('anchor-mid')) {
                    await page.reload();
                    await ready();
                    await page.getByRole('button', { name: modes.sv, exact: true }).click();
                    const sv = f.locator('textarea.vditor-sv:visible');
                    await sv.waitFor();
                    assert.equal((await sv.inputValue()).replaceAll('\r\n', '\n'), actual);
                    rec.reopened = true;
                }
            }
            rec.pass = true;
        }
        catch (e) {
            rec.error = String(e.message).slice(0, 450);
        }
        finally {
            console.log(c.id, rec.pass ? 'PASS' : 'FAIL', JSON.stringify(rec.actual), rec.error || '');
            if (out)
                await fs.writeFile(out, JSON.stringify(report, null, 2));
        }
    }
}
finally {
    await ctx?.close();
    await browser?.close();
    await svc?.close();
    const r = await fs.realpath(tmp);
    if (path.dirname(r) === await fs.realpath(os.tmpdir()) && path.basename(r).startsWith('localmd-smart-prose-'))
        await fs.rm(r, { recursive: true, force: true });
}
assert.deepEqual(report.issues, []);
assert.deepEqual(report.external, []);
assert.ok(report.tests.every(t => t.pass), 'some prose scenarios failed');
