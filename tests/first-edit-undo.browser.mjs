// On fresh mount, a true first key used to cancel the original undo baseline.
// Ctrl+S only persists state; it must not empty the undo/redo history.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const root = process.env.LOCALMD_QA_BUILD || process.cwd(), out = process.env.LOCALMD_QA_EVIDENCE;
process.chdir(root);
const req = createRequire(path.join(root, 'package.json')), { chromium } = req('playwright');
const { createServer } = await import(pathToFileURL(path.join(root, 'dist/server/server.js'))), { loadConfig } = await import(pathToFileURL(path.join(root, 'dist/server/config.js')));
const dir = await fs.mkdtemp(path.join(tmpdir(), 'LocalMD-mount-undo-')), notes = path.join(dir, 'notes');
await fs.mkdir(notes);
const imgs = await req('sharp')({ create: { width: 56, height: 28, channels: 3, background: '#789' } }).png().toBuffer();
await fs.writeFile(path.join(notes, 'sample.png'), imgs);
const rows = [['IMGFAST', 0, true], ['TXTFAST', 0, false], ['IMGSLOW', 220, true], ['TXTSLOW', 220, false]];
let b, svc;
const rs = { time: new Date().toISOString(), cases: [] };
const bom = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n'));
const content = (id, img) => '# ' + id + '\n\nFirst heading note.\n\n' + (img ? '![pic-' + id + '](sample.png)' : 'BODY-' + id) + '\n\nAfter stays here.\n';
for (const [id, , img] of rows)
    await fs.writeFile(path.join(notes, id + '.md'), bom(content(id, img)));
const lobby = path.join(notes, 'Lobby.md');
await fs.writeFile(lobby, '# Lobby\n\nOpen a probe.\n');
await fs.utimes(lobby, new Date(), new Date(Date.now() + 1800));
try {
    const cfg = loadConfig('localmd.example.yaml');
    cfg.roots = [{ id: 'qa', path: notes, access: 'edit' }];
    Object.assign(cfg.storage, { stateDir: path.join(dir, 'state'), imageDir: path.join(dir, 'images') });
    cfg.lan.sharesFile = path.join(dir, 'shares.yaml');
    cfg.save.mode = 'manual';
    cfg.logging.enabled = false;
    cfg.ui.mode = 'wysiwyg';
    const tcp = net.createServer();
    await new Promise((ok, no) => { tcp.once('error', no); tcp.listen(0, '127.0.0.1', ok); });
    cfg.server.port = tcp.address().port;
    await new Promise(ok => tcp.close(ok));
    svc = await createServer(cfg);
    await svc.app.listen({ host: '127.0.0.1', port: cfg.server.port });
    b = await chromium.launch({ channel: 'chrome', headless: true });
    rs.chrome = b.version();
    for (const [id, wait, img] of rows) {
        const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } }), p = await ctx.newPage();
        p.setDefaultTimeout(4000);
        const rec = { id, wait, img };
        let signal, readyFrame;
        const recv = new Promise(ok => signal = ok);
        try {
            const tm = () => performance.timeOrigin + performance.now();
            await p.exposeBinding('xMountPoint', (source, payload) => { readyFrame = source.frame; signal(payload); });
            await p.addInitScript(({ id, img }) => {
                const now = () => performance.timeOrigin + performance.now();
                if (window === parent) {
                    window.QAH = [];
                    new MutationObserver(() => { const f = document.querySelector('iframe.lmd-editor[aria-busy=false]'); if (f) {
                        let v = [f.getAttribute('src'), now()];
                        if (!window.QAH.some(x => x[0] === v[0] && v[1] - x[1] < 20))
                            window.QAH.push(v);
                    } }).observe(document, { subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
                    return;
                }
                window.QAU = [];
                for (const key of ['beforeinput', 'input', 'keydown'])
                    window.addEventListener(key, e => { if (e.type === 'keydown' && !['z', 's', 'X', 'x', 'Home', 'Control'].includes(e.key))
                        return; window.QAU.push([key, e.key || e.data || '', now(), e.isTrusted, document.activeElement?.tagName]); }, true);
                const mo = new MutationObserver(check);
                mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
                function check() { const pane = document.querySelector('.vditor-wysiwyg > [contenteditable=true]'); if (!pane || pane.querySelector('h1')?.textContent !== id)
                    return; const el = img ? pane.querySelector('img[alt="pic-' + id + '"]')?.closest('p') : Array.from(pane.querySelectorAll('p')).find(e => e.textContent === 'BODY-' + id); if (!el)
                    return; const box = el.getBoundingClientRect(); if (box.width < 5 || box.height < 2)
                    return; mo.disconnect(); window.QAM = now(); window.xMountPoint({ x: box.x + 2, y: box.y + Math.min(6, box.height / 2), dom: window.QAM }); }
            }, { id, img });
            await p.goto(svc.ticket());
            await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
            if (img) {
                await p.getByRole('button', { name: '设置', exact: true }).click();
                const panel = p.getByRole('dialog', { name: '设置', exact: true });
                await panel.getByRole('tab', { name: '编辑与保存', exact: true }).click();
                await panel.getByRole('radio', { name: '右对齐', exact: true }).click();
                await p.keyboard.press('Escape');
                await panel.waitFor({ state: 'hidden' });
            }
            if (!await p.frameLocator('iframe.lmd-editor').getByRole('heading', { name: 'Lobby', exact: true }).isVisible()) {
                await p.keyboard.press('Control+k');
                await p.getByRole('combobox').first().fill('Lobby.md');
                await p.getByRole('option').filter({ hasText: 'Lobby.md' }).first().click();
                await p.frameLocator('iframe.lmd-editor').getByRole('heading', { name: 'Lobby', exact: true }).waitFor();
            }
            await p.keyboard.press('Control+k');
            const search = p.getByRole('combobox').first();
            await search.fill(id + '.md');
            await p.getByRole('option').filter({ hasText: id + '.md' }).first().click();
            const point = await Promise.race([recv, new Promise((_, rej) => setTimeout(() => rej(Error('no editable target')), 4500))]);
            if (wait)
                await p.waitForTimeout(wait);
            const host = await readyFrame.frameElement().then(el => el.boundingBox());
            const hit = await readyFrame.evaluate(({ id, img }) => { const el = img ? document.querySelector('img[alt="pic-' + id + '"]')?.closest('p') : [...document.querySelectorAll('.vditor-wysiwyg p')].find(e => e.textContent === 'BODY-' + id); if (!el)
                throw Error('missing mounted target'); const b = el.getBoundingClientRect(); return { x: b.x + 2, y: b.y + Math.min(6, b.height / 2) }; }, { id, img });
            if (img) {
                const pic = readyFrame.locator('.vditor-wysiwyg p[data-lmd-standalone-image]').filter({ has: readyFrame.locator('img[alt="pic-' + id + '"]') });
                await pic.click({ position: { x: 2, y: 6 } });
            }
            else
                await p.mouse.click(host.x + hit.x, host.y + hit.y);
            await p.keyboard.press('Home');
            await p.keyboard.type('X');
            const file = path.join(notes, id + '.md'), original = content(id, img), changed = original.replace(img ? '![pic-' : 'BODY-', img ? 'X![pic-' : 'XBODY-');
            const before = await readyFrame.evaluate(() => ({ t: window.QAU, m: window.QAM, h: document.querySelector('.vditor-wysiwyg>.vditor-reset')?.innerHTML.slice(0, 460), undo: document.querySelector('[data-type=undo]')?.outerHTML.slice(0, 150) }));
            rec.eventsBefore = before.t;
            rec.firstFromDOM = (before.t.find(e => e[0] === 'beforeinput')?.[2] || 0) - before.m;
            const put = () => p.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/content') && r.ok(), { timeout: 3500 });
            const pending = put();
            await p.keyboard.press('Control+s');
            await pending;
            let d = await fs.readFile(file);
            rec.firstSaved = d.equals(bom(changed));
            if (!rec.firstSaved) {
                rec.firstSource = d.toString('utf8');
                throw Error('initial X was not saved into target');
            }
            ;
            await p.keyboard.press('Control+z');
            await p.waitForTimeout(180);
            rec.undoFrame = await readyFrame.evaluate(() => { const el = document.querySelector('.vditor-wysiwyg>.vditor-reset'); return { p: [...el.querySelectorAll('p')].slice(0, 4).map(p => [p.textContent, p.hasAttribute('data-lmd-standalone-image'), p.querySelector('img')?.getAttribute('data-lmd-src')]), undo: document.querySelector('[data-type=undo]')?.outerHTML.slice(0, 160), events: window.QAU }; });
            const second = put().then(() => true, () => false);
            await p.keyboard.press('Control+s');
            rec.secondPUT = await second;
            d = await fs.readFile(file);
            rec.undoSaved = d.equals(bom(original));
            rec.hostReady = await p.evaluate(() => window.QAH);
            if (!rec.undoSaved) {
                rec.undoSource = d.toString('utf8');
                throw Error('first edit not undone, persisted X after Ctrl+Z');
            }
            ;
            if (img)
                assert.ok(rec.undoFrame.p.some(x => x[1]), 'image alignment marker not restored although original bytes returned');
            rec.focusAfterUndo = await readyFrame.evaluate(() => { const pane = document.querySelector('.vditor-wysiwyg>.vditor-reset'); return { inside: pane.contains(getSelection()?.anchorNode), active: document.activeElement === pane }; });
            if (!rec.focusAfterUndo.inside)
                throw Error('undo lost editing selection');
            const redo = put();
            await p.keyboard.press('Control+y');
            await p.keyboard.press('Control+s');
            await redo;
            assert.deepEqual(await fs.readFile(file), bom(changed));
            rec.redoSaved = true;
        }
        catch (e) {
            rec.failure = e.message.slice(0, 280);
        }
        finally {
            await ctx.close();
            rs.cases.push(rec);
            if (out)
                await fs.writeFile(out, JSON.stringify(rs, null, 2));
        }
    }
}
finally {
    await b?.close();
    await svc?.close();
    if (path.dirname(dir) === tmpdir() && path.basename(dir).startsWith('LocalMD-mount-undo-'))
        await fs.rm(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(rs.cases.map(c => [c.id, c.firstFromDOM, c.firstSaved, c.undoSaved, c.failure])));
if (rs.cases.some(c => c.failure))
    process.exitCode = 1;
else
    assert.ok(rs.cases.some(c => c.wait === 0 && c.firstFromDOM >= 0 && c.firstFromDOM < 90), 'did not exercise the initial 90 ms: repeat with an idle machine');
