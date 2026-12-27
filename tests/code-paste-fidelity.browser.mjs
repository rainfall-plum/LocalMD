// True Chrome selection / clipboard and two independent saves. All OS files are
// synthetic and clipboard permissions are granted only to isolated headless Chrome.
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import { chromium } from 'playwright';
import { loadConfig } from '../dist/server/config.js';
import { createServer } from '../dist/server/server.js';
const root = process.cwd(), out = process.env.LOCALMD_QA_EVIDENCE;
const tick = String.fromCharCode(96), fence = tick.repeat(3), bom = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n'));
const entities = '&amp; / &#65; / &lt;tag&gt;';
const cases = [
    // id, mode, target, payload, refusal expected; optional existing text before MASK
    ['WF', 'wysiwyg', 'fence', entities, true], ['IF', 'ir', 'fence', entities, true],
    ['PART', 'wysiwyg', 'fence', 'amp;', true, '&'], ['FOK', 'ir', 'fence', 'a & b; &notAnEntity;', false],
    ['WT', 'wysiwyg', 'code', 'A|B', false], ['IT', 'ir', 'code', 'A|B', true],
    ['WP', 'wysiwyg', 'cell', 'A|B', false], ['IP', 'ir', 'cell', 'A|B', false],
    ['WN', 'wysiwyg', 'cell', 'A\nB', false], ['IN', 'ir', 'cell', 'A\nB', false],
    ['WTXT', 'wysiwyg', 'outside', 'A|B', false], ['ITXT', 'ir', 'outside', 'A|B', false],
    ['ISE', 'ir', 'cell', 'A\\|B', false], ['WSE', 'wysiwyg', 'cell', 'A\\|B', false],
];
const tail = '\n\n## AfterEditor\n\nNEXT_PARAGRAPH.\n\nEND_SENTINEL\n';
const docs = Object.fromEntries(cases.map(([id, , type, , , prefix = '']) => { const s = prefix + 'MASK'; return [id, '# Case ' + id + '\n\n' + (type === 'fence' ? fence + 'text\nBEFORE\nL ' + s + ' R\nAFTER\n' + fence : type === 'outside' ? 'LEFT ' + s + ' RIGHT' : '| H | J |\n| - | - |\n| LEFT ' + (type === 'code' ? tick + s + tick : s) + ' RIGHT | NEIGHBOR |') + tail]; }));
const dir = await fs.mkdtemp(path.join(tmpdir(), 'LocalMD-clip-ext-')), notes = path.join(dir, 'notes'), report = { tests: [], errors: [], external: 0 };
let b, ctx, svc;
async function sample(id, fn) {
    const rec = { id };
    let p;
    try {
        p = await ctx.newPage();
        p.setDefaultTimeout(4000);
        p.on('pageerror', e => report.errors.push(e.message));
        await p.addInitScript(() => { if (window !== parent) {
            window.QACE = [];
            for (const name of ['pointerup', 'paste', 'copy', 'drop'])
                addEventListener(name, e => window.QACE.push([name, e.isTrusted, e.target.nodeName]), true);
        } });
        const iddoc = id.split(':')[0], raw = docs[iddoc];
        await p.goto(svc.ticket());
        await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
        await p.keyboard.press('Control+k');
        await p.getByRole('combobox').first().fill(iddoc + '.md');
        await p.getByRole('option').filter({ hasText: new RegExp('(?:^|[^a-zA-Z])' + iddoc + '\\.md(?:$|[^a-zA-Z])') }).first().click();
        await p.frameLocator('iframe.lmd-editor').getByRole('heading', { name: 'Case ' + iddoc, exact: true }).waitFor();
        const frame = () => p.frames().find(f => f.url().includes('/editor.html')), pane = () => frame().locator('.vditor-wysiwyg>.vditor-reset:visible'), file = path.join(notes, iddoc + '.md');
        const guard = p.getByRole('button', { name: '允许转换', exact: true });
        if (await guard.isVisible())
            await guard.click();
        const inner = frame().getByRole('button', { name: '允许转换', exact: true });
        if (await inner.isVisible())
            await inner.click();
        const clip = (s) => p.evaluate(v => navigator.clipboard.writeText(v), s);
        async function glyph(where, needle) { await where.scrollIntoViewIfNeeded(); const f = await p.locator('iframe.lmd-editor').boundingBox(); const pts = await where.evaluate((e, s) => { const it = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n; while (n = it.nextNode()) {
            let i = n.data.indexOf(s);
            if (i < 0)
                continue;
            return [[i, .2], [i + s.length - 1, .8]].map(([j, f]) => { let r = document.createRange(); r.setStart(n, j); r.setEnd(n, j + 1); let b = r.getBoundingClientRect(); return [b.x + b.width * f, b.y + b.height * .52]; });
        } throw Error('missing visible needle ' + s); }, needle); return pts.map(([a, c]) => [f.x + a, f.y + c]); }
        async function text(where, needle, reverse = false, just = null) { const ps = await glyph(where, needle); if (just !== null) {
            await p.mouse.click(...ps[just]);
            return;
        } if (reverse)
            ps.reverse(); await p.mouse.move(...ps[0]); await p.mouse.down(); try {
            await p.mouse.move(...ps[1], { steps: 11 });
        }
        finally {
            await p.mouse.up();
        } const actual = await frame().evaluate(() => getSelection().toString()); assert.equal(actual, needle, 'mouse selection fidelity'); }
        const fenced = async () => { const group = pane().locator('[data-type=code-block]').first(); const ed = group.locator('.vditor-wysiwyg__pre>code'); if (!await ed.isVisible())
            await group.locator('.vditor-wysiwyg__preview').click(); await ed.waitFor({ state: 'visible' }); return ed; };
        const edit = async (s) => { await clip(s); await p.keyboard.press('Control+v'); };
        const mode = async (m) => { await p.getByRole('button', { name: { sv: '分屏预览', wysiwyg: '所见即所得', ir: '即时渲染' }[m], exact: true }).click(); await p.frameLocator('iframe.lmd-editor').locator('html[data-mode=' + m + ']').waitFor({ state: 'attached' }); await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(); };
        const arg = { p, frame, pane, clip, text, fenced, edit, mode, raw, rec, file };
        await fn(arg);
        rec.pass = true;
    }
    catch (e) {
        rec.error = e.message.slice(0, 500);
    }
    finally {
        await p?.close().catch(() => { });
        report.tests.push(rec);
        if (out)
            await fs.writeFile(out, JSON.stringify(report, null, 2));
    }
}
try {
    await fs.mkdir(notes);
    for (const [id, raw] of Object.entries(docs))
        await fs.writeFile(path.join(notes, id + '.md'), bom(raw));
    const cfg = loadConfig(path.join(root, 'localmd.example.yaml'));
    cfg.roots = [{ id: 'qa', path: notes, access: 'edit' }];
    Object.assign(cfg.storage, { stateDir: path.join(dir, 'state'), imageDir: path.join(dir, 'images') });
    cfg.save.mode = 'manual';
    cfg.ui.mode = 'wysiwyg';
    cfg.lan.sharesFile = path.join(dir, 'share.yaml');
    cfg.logging.enabled = false;
    const s = net.createServer();
    await new Promise((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', ok); });
    cfg.server.port = s.address().port;
    await new Promise(ok => s.close(ok));
    svc = await createServer(cfg);
    await svc.app.listen({ port: cfg.server.port, host: '127.0.0.1' });
    report.port = cfg.server.port;
    b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-sync', '--disable-background-networking', '--disable-component-update'] });
    report.chrome = b.version();
    const cd = await b.newBrowserCDPSession();
    assert.match((await cd.send('Browser.getVersion')).userAgent, /HeadlessChrome/);
    await cd.detach();
    ctx = await b.newContext({ viewport: { width: 1250, height: 820 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: svc.origin });
    await ctx.route(u => /^https?:/.test(u.href) && u.origin !== svc.origin, r => { report.external++; return r.abort(); });
    for (const [id, m, targetType, payload, blocked, prefix = ''] of cases.filter(([name]) => !process.argv[2] || process.argv.slice(2).includes(name)))
        await sample(id, async ({ p, frame, pane, text, fenced, edit, mode, raw, file, rec }) => {
            if (m === 'ir')
                await mode('ir');
            const active = () => m === 'ir' ? frame().locator('.vditor-ir>.vditor-reset:visible') : pane();
            let target = targetType === 'fence' && m === 'wysiwyg' ? await fenced() : active().getByText('MASK', { exact: false }).filter({ visible: true }).last();
            if (targetType === 'fence' && m === 'ir') {
                const block = active().locator('[data-type=code-block]').filter({ hasText: 'MASK' }).first();
                await target.click();
                const src = block.locator('pre:not([data-render]) code:visible').first();
                if (await src.isVisible())
                    target = src;
            }
            await text(target, 'MASK', true);
            const writes = [];
            p.on('response', res => { if (res.request().method() === 'PUT' && res.url().endsWith('/content'))
                writes.push(res.status()); });

            // acdacef deliberately enabled lossless single-line plain-cell pipe
            // replacement. The old WP/IP rejection case now exercises both a
            // genuinely unsafe multiline pipe and the supported single-line form.
            const plainCellPipe = id === 'WP' || id === 'IP';
            const cellRows = () => active().locator('table').first().evaluate(t => [...t.rows].map(r => [...r.cells].map(c => c.textContent.replaceAll('\u200b', '').trim())));
            const cellCaret = () => active().locator('table').first().evaluate(t => {
                const n = getSelection().focusNode, e = n?.nodeType === 1 ? n : n?.parentElement, cell = e?.closest('td,th');
                return cell?.closest('table') === t ? [cell.parentElement.rowIndex, cell.cellIndex] : null;
            });
            let beforeRows, expectedRows;
            if (plainCellPipe) {
                beforeRows = [['H', 'J'], ['LEFT MASK RIGHT', 'NEIGHBOR']];
                expectedRows = [['H', 'J'], ['LEFT A\\|B RIGHT', 'NEIGHBOR']];
                const oldStamp = (await fs.stat(file, {bigint:true})).mtimeNs;
                assert.deepEqual(await cellRows(), beforeRows);
                await edit(payload + '\nNEXT');
                await frame().getByText('未更改原文：', { exact: false }).filter({ visible: true }).first().waitFor();
                rec.protectedTip = await frame().locator('.vditor-tip:visible').allTextContents();
                assert.equal(await active().evaluate(() => getSelection().toString()), 'MASK', 'blocked multiline edit changed selection');
                assert.deepEqual(await cellRows(), beforeRows, 'blocked multiline edit changed cells');
                assert.deepEqual(await fs.readFile(file), bom(raw));
                assert.equal((await fs.stat(file,{bigint:true})).mtimeNs, oldStamp);
                assert.deepEqual(writes, []);
            }

            await edit(payload);
            await p.waitForTimeout(140);
            rec.tip = await frame().locator('.vditor-tip:visible').allTextContents();
            const events = await frame().evaluate(() => window.QACE || []);
            assert.ok(events.some(([name, trusted]) => name === 'paste' && trusted));

            if (plainCellPipe) {
                assert.equal(events.filter(([name, trusted]) => name === 'paste' && trusted).length, 2);
                rec.afterRows = await cellRows();
                assert.deepEqual(rec.afterRows, expectedRows);
                assert.deepEqual(await cellCaret(), [1,0]);
                assert.equal(await active().locator('table').count(), 1);
                assert.deepEqual(await fs.readFile(file), bom(raw));assert.deepEqual(writes, []);
                await p.keyboard.press('Control+z');await p.waitForTimeout(270);
                rec.undoneRows = await cellRows();assert.deepEqual(rec.undoneRows, beforeRows);
                await p.keyboard.press('Control+y');await p.waitForTimeout(270);
                rec.redoneRows = await cellRows();assert.deepEqual(rec.redoneRows, expectedRows);
                assert.deepEqual(await fs.readFile(file), bom(raw));assert.deepEqual(writes, []);
            }

            const saved = async () => { const btn = p.getByRole('button', { name: /^保存原文件/ }).first(); await Promise.all([p.waitForResponse(v => v.request().method() === 'PUT' && v.url().endsWith('/content') && v.ok(), { timeout: 5500 }), btn.click({ timeout: 5000 })]); return fs.readFile(file); };
            const source = () => frame().locator('textarea.vditor-sv:visible');
            const replacement = targetType === 'code' || targetType === 'cell' ? payload.replaceAll('|', '\\|') : payload;
            let first;
            if (blocked) {
                await frame().getByText('未更改原文：', { exact: false }).filter({ visible: true }).first().waitFor();
                assert.equal(await active().evaluate(() => getSelection().toString()), 'MASK', 'blocked edit changed selection');
                assert.deepEqual(await fs.readFile(file), bom(raw));
                assert.deepEqual(writes, []);
                await mode('sv');
                const field = source();
                assert.equal(await field.inputValue(), raw);
                // Fallback is exercised by keyboard in the real source editor; a literal GFM pipe is escaped explicitly.
                const pos = raw.indexOf('MASK'), before = raw.slice(0, pos).split('\n');
                await field.focus();
                await p.keyboard.press('Control+Home');
                for (let i = 1; i < before.length; i++)
                    await p.keyboard.press('ArrowDown');
                await p.keyboard.press('Home');
                for (let i = 0; i < before.at(-1).length; i++)
                    await p.keyboard.press('ArrowRight');
                for (let i = 0; i < 4; i++)
                    await p.keyboard.press('Shift+ArrowRight');
                assert.equal(await field.evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), 'MASK');
                await edit(replacement);
                assert.equal(await field.inputValue(), raw.replace('MASK', replacement));
                first = await saved();
                assert.deepEqual(first, bom(raw.replace('MASK', replacement)));
            }
            else {
                first = await saved();
            }

            if (plainCellPipe) {
                const actual = first.toString('utf8').replace(/^\ufeff/, '').replaceAll('\r\n','\n');
                assert.deepEqual(first, bom(actual), 'BOM/CRLF retained');
                const left = raw.slice(0,raw.indexOf('| H | J |'));
                assert.ok(actual.startsWith(left) && actual.endsWith(tail), 'untargeted content changed');
                // The rich serializer may align table delimiters within the one
                // changed table. Never allow extra rows, columns, or text.
                const lines = actual.slice(left.length,-tail.length).split('\n');
                assert.equal(lines.length, 3);
                assert.match(lines[0], /^\|\s*H\s*\|\s*J\s*\|$/);
                assert.match(lines[1], /^\|\s*-+\s*\|\s*-+\s*\|$/);
                assert.match(lines[2], /^\|\s*LEFT A\\\|B RIGHT\s*\|\s*NEIGHBOR\s*\|$/);
                assert.deepEqual(writes, [200]);
            }

            rec.first = first.toString('utf8');
            assert.ok(rec.first.includes('END_SENTINEL') && rec.first.includes('NEXT_PARAGRAPH'));
            await p.reload();
            await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
            const initialSource = rec.first.slice(1).replaceAll('\r\n', '\n');
            if (targetType === 'code' || targetType === 'cell') {
                await mode(m);
                const cells = await active().locator('tbody tr td').allTextContents();
                rec.cells = cells; if (payload.includes("\n")) rec.multiline = await active().locator("tbody tr td").first().evaluate(el => ({text:el.innerText,html:el.innerHTML}));
                assert.equal(cells.length, 2);
                assert.equal(cells[1].trim(), 'NEIGHBOR');
                if ((blocked || plainCellPipe) && targetType === 'cell') {
                    if(plainCellPipe)assert.deepEqual(await cellRows(), expectedRows, 'rich cell fidelity on reopen');
                    // Rich editing can expose the escape character. Verify what an actual reader sees.
                    await p.getByRole('button', { name: '更多', exact: true }).click();
                    await p.getByRole('menuitemcheckbox', { name: '阅读模式' }).click();
                    const preview = frame().locator('.vditor-preview > .vditor-reset:visible');
                    await preview.locator('tbody tr td').first().waitFor();
                    const readerCells = await preview.locator('tbody tr td').allTextContents();
                    rec.reader = readerCells;
                    assert.deepEqual(readerCells, ['LEFT A|B RIGHT', 'NEIGHBOR']);
                    await p.keyboard.press('Escape');
                }
                else if (payload.includes('\n')) {
                    assert.equal(rec.multiline.text, 'LEFT A\nB RIGHT', 'multiline cell must render a real line break'); assert.match(rec.multiline.html, /<br\s*\/?>/i);
                }
                else
                    assert.ok(cells[0].replaceAll('\u200b', '').includes(payload), 'first cell differs: ' + JSON.stringify(cells));
            }
            else if (targetType === 'fence') {
                assert.ok(initialSource.includes('L ' + prefix + payload + ' R\nAFTER'), 'fenced literal altered');
            }
            else
                assert.ok(initialSource.includes('LEFT ' + payload + ' RIGHT'));
            await mode('sv');
            const field = source();
            assert.equal(await field.inputValue(), initialSource);
            await field.focus();
            await p.keyboard.press('Control+End');
            await p.keyboard.type('SECOND_EDIT');
            const second = await saved();
            assert.deepEqual(second, bom(initialSource + 'SECOND_EDIT'));
            await p.reload();
            await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
            await mode('sv');
            assert.equal(await source().inputValue(), initialSource + 'SECOND_EDIT');
            assert.deepEqual(writes, [200, 200]);
            rec.outcome = plainCellPipe ? 'hazard protected; escaped single-line pipe, undo/redo and reopen' : blocked ? 'protected then split source exact' : 'rich edit and reopen';
            rec.writes = writes;
        });
}
finally {
    await ctx?.close().catch(() => { });
    await b?.close().catch(() => { });
    await svc?.close().catch(() => { });
    if (out)
        await fs.writeFile(out, JSON.stringify(report, null, 2));
    if (path.dirname(dir) === tmpdir() && path.basename(dir).startsWith('LocalMD-clip-ext-'))
        await fs.rm(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(report.tests.map(({ id, pass, error, outcome }) => ({ id, pass, error, outcome }))));
assert.equal(report.tests.length, process.argv[2] ? process.argv.slice(2).length : cases.length); assert.deepEqual(report.errors, []);
assert.equal(report.external, 0);
assert.ok(report.tests.every(x => x.pass), 'clipboard fidelity failures');
