// Run after npm run build, against temporary fixtures only. Optional screenshot:
// LOCALMD_EXCLUSION_SCREENSHOT=/path/proof.png node tests/document-exclusions.browser.mjs
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { stringify } from 'yaml';
import { createServer } from '../dist/server/server.js';
import { loadConfig } from '../dist/server/config.js';

const temp = await mkdtemp(path.join(tmpdir(),'LocalMD-exclusion-ui-'));
const notes = path.join(temp,'notes'), nested = path.join(notes,'子目录');
let browser, service;
try {
  await mkdir(nested,{recursive:true});
  const latest = path.join(notes,'目录导览.md');
  const excluded = path.join(nested,'草稿-较新.md');
  await writeFile(latest,'# 目录导览\n\n公开笔记。\n');
  await writeFile(path.join(nested,'会议记录.md'),'# 会议记录\n');
  await writeFile(excluded,'# 不应进入编辑器\n');
  const now = new Date();
  await utimes(latest,now,new Date(now.getTime()+2000));
  await utimes(excluded,now,new Date(now.getTime()+5000));
  const config = path.join(temp,'test.yaml');
  await writeFile(config,stringify({roots:[{id:'notes',path:'D:\\LocalMD-Test-Notes',access:'read'}],
    storage:{stateDir:'D:\\LocalMD-Test-State',imageDir:'D:\\LocalMD-Test-Images'},
    scan:{excludeFiles:[{match:'prefix',value:'草稿-'}]},plantuml:{enabled:false}}));
  const cfg=loadConfig(config);
  cfg.roots[0].path=notes;
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});
  cfg.server.port = await new Promise((resolve,reject)=>{
    const probe=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{
      const port=probe.address().port; probe.close(()=>resolve(port));
    });
  });
  service=await createServer(cfg);
  await service.app.listen({port:cfg.server.port,host:'127.0.0.1'});
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE ?
    {executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE} : {channel:process.env.BROWSER_CHANNEL||'chrome'})});
  const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'light'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.goto(service.ticket());
  await page.locator('.breadcrumb [aria-current=page]').filter({hasText:'目录导览.md'}).waitFor();
  await page.frameLocator('iframe.lmd-editor').locator('h1:visible').filter({hasText:'目录导览'}).first().waitFor();
  assert.equal(await page.title(),'目录导览','latest hidden file is never selected');
  const docs=await page.evaluate(async()=> (await (await fetch('/api/catalog')).json()).docs);
  assert.deepEqual(docs.map(d=>d.path).sort(),['子目录/会议记录.md','目录导览.md']);
  await page.keyboard.press('Control+k');
  const search=page.getByRole('combobox',{name:'搜索文件'});
  await search.fill('会议记录'); await page.getByRole('option').filter({hasText:'会议记录.md'}).waitFor();
  await search.fill('草稿-'); await page.getByText('没有匹配的文件',{exact:true}).waitFor();
  assert.equal(await page.getByRole('option').count(),0);
  if (process.env.LOCALMD_EXCLUSION_SCREENSHOT) await page.screenshot({path:process.env.LOCALMD_EXCLUSION_SCREENSHOT,animations:'disabled'});
  await search.press('Escape');
  await rename(latest,path.join(notes,'草稿-目录导览.md'));
  await rename(path.join(nested,'会议记录.md'),path.join(nested,'草稿-会议记录.md'));
  await page.getByText('暂无文档',{exact:true}).waitFor();
  await page.reload();
  await page.getByText('暂无文档',{exact:true}).waitFor();
  const remaining=await page.evaluate(async()=> (await (await fetch('/api/catalog')).json()).docs);
  assert.deepEqual(remaining,[],'all-excluded catalog stays empty after browser reload');
  assert.deepEqual(errors,[]);
  console.log('Browser verified: latest visible document, rendered editor, catalog and search filtering, live rename, all-excluded workspace after reload.');
} finally {
  await browser?.close(); await service?.close(); await rm(temp,{recursive:true,force:true,maxRetries:3});
}
