import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { stringify } from 'yaml';
import { loadConfig } from '../src/config.js';
import { compileDocumentExclusions } from '../src/document-exclusions.js';
import { createServer } from '../src/server.js';

const opened = vi.hoisted(() => new Set<string>());
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: (...args: Parameters<typeof fs.open>) => {
    opened.add(String(args[0])); return fs.open(...args);
  }};
});

test('matches literal names and prefixes or Unicode regex with per-rule case handling', () => {
  const skip = compileDocumentExclusions(['A[1].md', { match: 'exact', value: 'Only.md', caseSensitive: true },
    { match: 'prefix', value: '草稿-X' }, { match: 'prefix', value: 'TMP', caseSensitive: true },
    { match: 'regex', value: '^纪要-[0-9]{4}\\.md$' }, { match: 'regex', value: 'Secret', caseSensitive: true }]);
  for (const name of ['a[1].MD','Only.md','草稿-x1.markdown','TMP-1.md','纪要-2026.MD','aSecretB.md']) expect(skip(name),name).toBe(true);
  for (const name of ['A1.md','only.md','tmp-1.md','纪要-26.md','纪要-2026xmd','secret.md','a[1].md.bak']) expect(skip(name),name).toBe(false);
  expect(compileDocumentExclusions()('any.md')).toBe(false);
});

test('invalid file exclusions reject startup with a field index, without rewriting YAML', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'LocalMD-exclusion-config-'));
  try {
    const file = path.join(dir,'config.yaml');
    const check = async (rules: unknown, message: RegExp) => {
      const yaml = stringify({roots:[{id:'sample', path:'D:\\Notes', access:'read'}],scan:{excludeFiles:rules}});
      await writeFile(file,yaml);
      expect(() => loadConfig(file)).toThrow(message);
      expect(await readFile(file,'utf8')).toBe(yaml);
    };
    await check(['ok.md',{match:'regex',value:'['}], /scan\.excludeFiles\.1\.value：正则表达式无效/);
    await check([{match:'exact',value:'xxx',caseSensitive:'false'}], /scan\.excludeFiles\.0/);
    await check(['sub/file.md'], /scan\.excludeFiles\.0/);
    await check([{match:'regex', value:'a'.repeat(257)}], /scan\.excludeFiles\.0/);
    await check(Array(129).fill('a.md'), /scan\.excludeFiles/);
    await check([{match:'regex', value:'(a+)+$'}], /scan\.excludeFiles\.0\.value：正则表达式过于复杂/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('excluded docs stay unread across startup, API, watcher changes and removal of the rule', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'LocalMD-exclusion-store-'));
  const root = path.join(dir,'notes'), nested = path.join(root,'草稿-目录.md'), cfgFile = path.join(dir,'config.yaml');
  const hidden = path.join(nested,'草稿-敏感.md');
  let svc: Awaited<ReturnType<typeof createServer>> | undefined;
  let headers: Record<string,string> = {};
  const start = async (filter: boolean) => {
    await writeFile(cfgFile, stringify({
      roots:[{id:'sample',path:'D:\\Sample-notes',access:'edit'}], storage:{stateDir:'D:\\Sample-state',imageDir:'D:\\Sample-images'},
      scan:{settleMs:20, reconcileSeconds:60, ...(filter ? {excludeFiles:['HIDE.md',{match:'prefix', value:'草稿-'}]} : {})},
      plantuml:{enabled:false},
    }));
    const cfg = loadConfig(cfgFile);
    cfg.roots[0].path=root;
    cfg.storage.stateDir=path.join(dir,'state'); cfg.storage.imageDir=path.join(dir,'images');
    svc = await createServer(cfg);
    headers={host:new URL(svc.origin).host, origin:svc.origin};
    const login = await svc.app.inject({url:'/api/session',method:'POST',headers,payload:{ticket:svc.ticket().split('#')[1]}});
    expect(login.statusCode).toBe(200);
    headers.cookie=String(login.headers['set-cookie']).split(';')[0]; headers['x-csrf-token']=login.json().csrf;
  };
  const call = (url:string,method:'GET'|'PUT'|'POST'='GET',payload?:object) => svc!.app.inject({url:'/api'+url,method,headers,payload});
  const docs = async () => (await call('/catalog')).json().docs as {path:string;docId:string}[];
  const names = async () => (await docs()).map(d=>d.path);
  try {
    await mkdir(nested,{recursive:true});
    await writeFile(hidden,'# 初版');
    await writeFile(path.join(root,'hide.md'),'# 排除');
    await writeFile(path.join(nested,'保留.md'),'# 保留');
    await start(false);
    const old = (await docs()).find(x=>x.path.endsWith('/草稿-敏感.md'))!;
    const url='/docs/'+old.docId;
    const initial=(await call(url)).json();
    expect(initial.text).toBe('# 初版');
    const lease=(await call(url+'/lease','POST',{action:'acquire',tabId:'fixture'})).json();
    expect((await call(url+'/content','PUT',{...lease,baseRev:initial.baseRev,branch:'saved',editSeq:1,
      requestId:crypto.randomUUID(),text:'# 不展示'})).statusCode).toBe(200);
    const version=(await call(url+'/history')).json()[0].version;
    const original=(await call(url)).json();
    expect(original.text).toBe('# 不展示');
    const draft = {baseText:original.text,baseRev:original.baseRev,text:'原草稿',editSeq:1};
    expect((await call(url+'/drafts/example','PUT',draft)).statusCode).toBe(200);
    await svc!.close(); svc=undefined; opened.clear();
    await start(true);
    expect(await names()).toEqual(['草稿-目录.md/保留.md']);
    for(const endpoint of [url,url+'/history',url+'/history/'+version,url+'/images?path=demo.png']) expect((await call(endpoint)).statusCode).toBe(404);
    expect((await call(url+'/lease','POST',{action:'acquire',tabId:'sample'})).statusCode).toBe(404);
    expect((await call(url+'/drafts/example','PUT',draft)).statusCode).toBe(404);
    const eligible = path.join(root,'新建.md'), ignored = path.join(root,'草稿-新建.md');
    await writeFile(ignored,'# 不解析');
    await writeFile(eligible,'# 可以解析');
    await vi.waitFor(async()=>{ expect(await names()).toContain('新建.md'); },{timeout:5500,interval:70});
    expect(await names()).not.toContain('草稿-新建.md');
    await rename(eligible,path.join(root,'草稿-改名.md'));
    await vi.waitFor(async()=>{ expect(await names()).not.toContain('新建.md'); },{timeout:5500,interval:70});
    await rename(ignored,eligible);
    await vi.waitFor(async()=>{
      const entries=await docs(), child=entries.find(x=>x.path==='新建.md');
      expect(child).toBeTruthy(); expect((await call('/docs/'+child!.docId)).json().text).toBe('# 不解析');
      expect(entries.some(x=>x.path==='草稿-改名.md')).toBe(false);
    },{timeout:5500,interval:70});
    for (const f of [hidden,path.join(root,'hide.md'),ignored,path.join(root,'草稿-改名.md')]) expect(opened.has(f),f).toBe(false);
    expect(opened.has(eligible)).toBe(true); // read instrumentation is active
    await svc!.close(); svc=undefined;
    await start(false);
    const restored=(await call(url)).json();
    expect(restored.text).toBe('# 不展示');
    expect((await call(url+'/history/'+version)).json().text).toBe('# 初版');
    expect(restored.drafts.map((d:{text:string})=>d.text)).toContain('原草稿');
  } finally { await svc?.close(); await rm(dir,{recursive:true,force:true,maxRetries:3}); }
},20000);
