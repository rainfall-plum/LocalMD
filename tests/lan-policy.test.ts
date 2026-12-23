import { lstat, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import * as fileOps from '../src/storage/files.js';
import { allows, LanPolicy, type SharePolicy, type ShareRef } from '../src/lan-policy.js';

const base = () => ({ version: 1 as const, enabled: false, files: [] as ShareRef[], folders: [] as ShareRef[], excludeFiles: [] as ShareRef[] });
const ref = (root: string, path: string): ShareRef => ({ root, path });
let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), 'LocalMD-lan-policy-')); });
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });

it('missing file returns a disabled empty share set, and idempotent disabled writes create nothing', async () => {
  const store = new LanPolicy(path.join(dir, 'missing.yaml'));
  expect(await store.read()).toEqual(base());
  expect(await store.updateEnabled(false)).toEqual(base());
  expect(await store.updateDocument('main','guide.md',false)).toEqual(base());
  await expect(readFile(store.file)).rejects.toMatchObject({code:'ENOENT'});
});
it('owner can prepare shares while off; new readers immediately use the saved set and master switch', async () => {
  const store = new LanPolicy(path.join(dir, 'prepare.yaml'));
  await store.updateDocument('main','guide.md',true);
  const before = await store.read();
  expect(before.enabled).toBe(false);
  expect(allows(before,'main','guide.md')).toBe(true);
  await store.updateEnabled(true);
  const fresh = new LanPolicy(store.file);
  expect((await fresh.read()).enabled).toBe(true);
  await store.updateEnabled(false);
  expect((await fresh.read()).enabled).toBe(false);
  expect((await fresh.read()).files).toEqual([ref('main','guide.md')]);
},20000);
it('folder deny and re-allow affect only the selected document, preserving sibling and unrelated explicit rules', async () => {
  const store = new LanPolicy(path.join(dir,'overrides.yaml'));
  await writeFile(store.file, stringify({...base(),enabled:true,files:[ref('main','p/a.md'),ref('extra','k.md')],folders:[ref('main','p')]}));
  const off = await store.updateDocument('main','p/a.md',false);
  expect(allows(off,'main','p/a.md')).toBe(false);
  expect(allows(off,'main','p/b.md')).toBe(true);
  expect(off.files).toEqual([ref('extra','k.md')]);
  expect(off.excludeFiles).toEqual([ref('main','p/a.md')]);
  const on = await store.updateDocument('main',String.raw`p\a.md`,true);
  expect(on.excludeFiles).toEqual([]);
  expect(on.files).toEqual([ref('extra','k.md')]);
  expect(allows(on,'main','p/a.md')).toBe(true);
  const off2 = await store.updateDocument('extra','k.md',false);
  expect(off2.files).toEqual([]);
  expect(off2.excludeFiles).toEqual([]);
},20000);
it('external policy edits are live; a broken or incomplete edit never uses the previous valid snapshot', async () => {
  const store = new LanPolicy(path.join(dir,'manual.yaml'));
  const grant = stringify({...base(),enabled:true,folders:[ref('main','.')]});
  await writeFile(store.file,grant);
  expect(allows(await store.read(),'main','nested/a.md')).toBe(true);
  await writeFile(store.file,'version: 1\nenabled: true\nfolders: []\nfiles: []\n');
  await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
  await expect(store.updateEnabled(false)).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
  await writeFile(store.file, stringify({...base(),enabled:true,excludeFiles:[ref('main','nested/a.md')]}));
  expect(allows(await store.read(),'main','nested/a.md')).toBe(false);
  await rm(store.file);
  expect(await store.read()).toEqual(base());
});
it('editing a master switch preserves manual comments, Unicode, UTF8 BOM, CRLF and other rules', async () => {
  const store = new LanPolicy(path.join(dir,'comments.yml'));
  const original = '\uFEFF# owner note\r\nversion: 1\r\nenabled: false # manual switch\r\nfolders:\r\n  - {root: 公开, path: 归档} # folder owner\r\nfiles: []\r\nexcludeFiles: []\r\n';
  await writeFile(store.file,original);
  const first = await store.updateEnabled(true);
  expect(allows(first,'公开','归档/春节.md')).toBe(true);
  const updated = await readFile(store.file,'utf8');
  for (const comment of ['# owner note','# manual switch','# folder owner']) expect(updated).toContain(comment);
  expect(updated.startsWith('\uFEFF')).toBe(true);
  expect(updated.replaceAll('\r\n','')).not.toContain('\n');
  await store.updateEnabled(true); // semantic no-op must not reserialize
  expect(await readFile(store.file,'utf8')).toBe(updated);
},15000);
it('sibling store instances serialize independent changes without clobbering each other or leaving sidecars', async () => {
  const instances = Array.from({length:4},()=>new LanPolicy(path.join(dir,'parallel.yaml')));
  await Promise.all(instances.map((store,i)=>store.updateDocument('main','part-'+i+'.md',true)));
  const saved = await instances[0].read();
  for(let i=0;i<instances.length;i++) expect(allows(saved,'main','part-'+i+'.md')).toBe(true);
  expect((await readdir(dir)).filter(n=>n.startsWith('.localmd-lan-'))).toEqual([]);
},30000);
it('existing invalid or oversized policies are neither interpreted nor overwritten', async () => {
  const store = new LanPolicy(path.join(dir,'invalid.yaml'));
  const invalids: (string|Buffer)[] = [
    '', '---\n', '[]', 'version: 1\nenabled: true\nfiles:\n', stringify({...base(),version:2}),
    stringify({...base(),enabled:'true'}), stringify({...base(),files:null}),
    stringify({...base(),unexpected:true}), stringify({...base(),folders:[{root:'x'}]}),
    stringify({...base(),files:[{root:'x',path:'one.md',other:1}]}),
    stringify({...base(),files:[ref('x','not-markdown.json')]}),
    stringify(base())+'enabled: true\n', Buffer.from([0xff,0x00]), Buffer.alloc(1024*1024+1,32),
  ];
  for(const invalid of invalids){
    await writeFile(store.file,invalid);
    await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
    await expect(store.updateDocument('main','draft.md',true)).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
    // Compare exact bytes without Vitest's generic structural comparison of a
    // megabyte-sized Buffer. Keep all invalid inputs and the original timeout.
    expect((await readFile(store.file)).equals(Buffer.from(invalid)), 'invalid policy bytes must remain untouched').toBe(true);
  }
});
it('relative path and directory rules reject ambiguous input instead of expanding it', async () => {
  const store = new LanPolicy(path.join(dir,'paths.yaml'));
  const malformed = ['/root','../sibling','a/../b','a//b','c:drive','p/','./docs','NUL','a.','a ','',String.raw`\\nas\grp`];
  for (const p of malformed) {
    await writeFile(store.file,stringify({...base(),folders:[ref('main',p)]}));
    await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
  }
  await rm(store.file);
  for(const p of ['.','a.md:stream','notes.txt','/a.md',String.raw`C:\docs\a.md`,'folder/../a.md']){
    await expect(store.updateDocument('main',p,true)).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
    expect(allows({...base(),enabled:true,folders:[ref('main','.')]},'main',p)).toBe(false);
  }
});
it('refuses directory paths and relative file names in the constructor',()=>{
  for(const file of ['relative.yaml','../shares.yml',path.join(dir,'notes.md')])expect(()=>new LanPolicy(file)).toThrow();
});

it('a manual edit that races the final commit is preserved; the owner must retry against the new list', async () => {
  const store = new LanPolicy(path.join(dir, 'racing-owner.yml'));
  await writeFile(store.file, stringify({ ...base(), enabled: true, folders: [ref('main', '.')] }));
  const manual = '# edited manually\n' + stringify({ ...base(), enabled: false, files: [ref('other', 'keep.md')] });
  const replace = fileOps.replaceExisting;
  const race = vi.spyOn(fileOps, 'replaceExisting').mockImplementationOnce(async (...args) => {
    await writeFile(store.file, manual);
    return replace(...args); // real native save, not an invented conflict response
  });
  try {
    await expect(store.updateDocument('main', 'guide.md', false)).rejects.toMatchObject({ statusCode: 409 });
    expect(await readFile(store.file, 'utf8')).toBe(manual);
    const result = await store.read();
    expect(result.enabled).toBe(false);
    expect(allows(result, 'main', 'guide.md')).toBe(false);
    expect(allows(result, 'other', 'keep.md')).toBe(true);
  } finally { race.mockRestore(); }
}, 15000);

it('reuses one verified read for repeated polling and performs a bounded backstop without re-parsing unchanged bytes', async () => {
  let now=0;
  const store=new LanPolicy(path.join(dir,'read-cache.yml'),()=>now);
  const realReads=vi.spyOn(fileOps,'stableRead');
  try {
    const contents=stringify({...base(),enabled:true,files:[ref('main','one.md')]});
    await writeFile(store.file,contents);
    const initial=await store.read();
    for(let poll=1;poll<=64;poll++){
      now=poll*25;
      expect(await store.read()).toBe(initial);
    }
    expect(realReads).toHaveBeenCalledTimes(1);
    now=1999;
    expect(await store.read()).toBe(initial);
    expect(realReads).toHaveBeenCalledTimes(1);
    now=2000;
    expect(await store.read()).toBe(initial);
    expect(realReads).toHaveBeenCalledTimes(2);
    now=3999;
    expect(await store.read()).toBe(initial);
    expect(realReads).toHaveBeenCalledTimes(2);
  } finally { realReads.mockRestore(); }
});

it('checks ctime/identity for a same-size edit with restored mtime and an atomic replacement with BOM/CRLF', async () => {
  const store=new LanPolicy(path.join(dir,'read-replace.yaml'),()=>0);
  const referenceTime=new Date('2025-08-01T12:00:00.000Z');
  const stampFile=(file:string)=>utimes(file,referenceTime,referenceTime);
  const text=(name:string)=>'\uFEFF'+stringify({...base(),enabled:true,files:[ref('main',name)]}).replaceAll('\n','\r\n');
  const actualReads=vi.spyOn(fileOps,'stableRead');
  try {
    const first=text('one.md'),second=text('two.md'),third=text('tri.md');
    expect(Buffer.byteLength(first)).toBe(Buffer.byteLength(second));
    expect(Buffer.byteLength(first)).toBe(Buffer.byteLength(third));
    await writeFile(store.file,first);
    await stampFile(store.file);
    const before=await lstat(store.file,{bigint:true});
    const initial=await store.read();
    expect(allows(initial,'main','one.md')).toBe(true);
    await sleep(25); // Windows timestamp updates need a real filesystem clock tick.
    await writeFile(store.file,second);
    await stampFile(store.file);
    const afterEdit=await lstat(store.file,{bigint:true});
    expect(afterEdit.ino).toBe(before.ino);
    expect(afterEdit.mtimeNs).toBe(before.mtimeNs);
    const edited=await store.read();
    expect(allows(edited,'main','one.md')).toBe(false);
    expect(allows(edited,'main','two.md')).toBe(true);
    const temp=store.file+'.new';
    await writeFile(temp,third);
    await stampFile(temp);
    await rename(temp,store.file);
    const replaced=await lstat(store.file,{bigint:true});
    expect(replaced.ino).not.toBe(afterEdit.ino);
    expect(replaced.mtimeNs).toBe(afterEdit.mtimeNs);
    const snapshot=await store.read();
    expect(allows(snapshot,'main','two.md')).toBe(false);
    expect(allows(snapshot,'main','tri.md')).toBe(true);
    expect(actualReads).toHaveBeenCalledTimes(3);
    expect(await readFile(store.file,'utf8')).toBe(third);
  } finally { actualReads.mockRestore(); }
});

it('never reuses a cached policy after deletion or corrupt replacement; recreation takes its own identity', async () => {
  const store=new LanPolicy(path.join(dir,'read-delete.yml'),()=>0);
  const policyFor=(p:string)=>stringify({...base(),enabled:true,files:[ref('main',p)]});
  await writeFile(store.file,policyFor('one.md'));
  expect(allows(await store.read(),'main','one.md')).toBe(true);
  await rm(store.file);
  expect(await store.read()).toEqual(base());
  await writeFile(store.file,policyFor('two.md'));
  const recreated=await store.read();
  expect(allows(recreated,'main','one.md')).toBe(false);
  expect(allows(recreated,'main','two.md')).toBe(true);
  const temp=store.file+'.new';
  await writeFile(temp,policyFor('bad.ts'));
  await rename(temp,store.file);
  await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
  await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
  await rm(store.file);
  expect(await store.read()).toEqual(base());
});

it('a stale metadata observation cannot suppress the full read beyond the refresh limit', async () => {
  let now=0;
  const store=new LanPolicy(path.join(dir,'read-backstop.yml'),()=>now);
  const valid=stringify({...base(),enabled:true,files:[ref('main','one.md')]});
  await writeFile(store.file,valid);
  const old=await store.read();
  const unchanged=await lstat(store.file,{bigint:true});
  const mocked=vi.spyOn(store as unknown as {stamp():Promise<typeof unchanged|undefined>},'stamp').mockResolvedValue(unchanged);
  const reads=vi.spyOn(fileOps,'stableRead');
  try {
    // Simulate a filesystem/tool returning the original metadata even though data is different.
    // The fallback uses the real stableRead implementation, not this metadata shortcut.
    await writeFile(store.file,valid.replace('one.md','bad.ts'));
    now=1999;
    expect(await store.read()).toBe(old);
    expect(reads).not.toHaveBeenCalled();
    now=2000;
    await expect(store.read()).rejects.toMatchObject({code:'INVALID_LAN_POLICY'});
    expect(reads).toHaveBeenCalledTimes(1);
    mocked.mockRestore();
    await writeFile(store.file,valid.replace('one.md','two.md'));
    const recovered=await store.read();
    expect(allows(recovered,'main','one.md')).toBe(false);
    expect(allows(recovered,'main','two.md')).toBe(true);
    expect(await store.read()).toBe(recovered);
    expect(reads).toHaveBeenCalledTimes(2);
  } finally { mocked.mockRestore();reads.mockRestore(); }
});

type Probe = {id:string; root:string; filename:string; groupRoot?:boolean; groupProjects?:boolean; groupParent?:boolean; groupPartner?:boolean; alpha?:boolean; beta?:boolean; solo?:boolean};
// The independent oracle below uses known membership tags, not production path comparison.
const win = process.platform === 'win32';
const probes: Probe[] = [
  {id:'root-A',root:'main',filename:'INDEX.md',groupRoot:true,solo:true},
  {id:'root-B',root:'main',filename:'private.markdown',groupRoot:true},
  {id:'folder-document',root:'main',filename:'project/alpha.md',groupRoot:true,groupProjects:true,alpha:true},
  {id:'folder-sibling',root:'main',filename:'project/beta.markdown',groupRoot:true,groupProjects:true,beta:true},
  {id:'descendant',root:'main',filename:'project/docs/v2/alpha.md',groupRoot:true,groupProjects:true,groupParent:true},
  {id:'folder-prefix-sibling',root:'main',filename:'project-old/alpha.md',groupRoot:true},
  {id:'child-folder-adjacent',root:'main',filename:'project/docs-old/v2/alpha.md',groupRoot:true,groupProjects:true},
  {id:'literal-brackets-and-emoji',root:'main',filename:'project/docs/[v3]/说明📝.md',groupRoot:true,groupProjects:true,groupParent:true},
  {id:'backslash-path',root:'main',filename:String.raw`project\docs\index.md`,groupRoot:true,groupProjects:true,groupParent:true},
  {id:'case-variant',root:'main',filename:'PROJECT/ALPHA.MD',groupRoot:true,groupProjects:win,alpha:win},
  {id:'same-path-other-root',root:'other',filename:'project/alpha.md',groupPartner:true},
  {id:'different-root-id-case',root:'MAIN',filename:'project/alpha.md'},
  {id:'partner-independent',root:'other',filename:'project/docs/read.MD',groupPartner:true},
  {id:'non-Markdown',root:'main',filename:'project/docs/diagram.svg'},
];
type Rule = {name:string; refs:ShareRef[]; hit:(p:Probe)=>boolean};
const folders: Rule[] = [
  {name:'none',refs:[],hit:()=>false},
  {name:'entire-root',refs:[ref('main','.')],hit:p=>!!p.groupRoot},
  {name:'project-only',refs:[ref('main','project')],hit:p=>!!p.groupProjects},
  {name:'two-independent-subtrees',refs:[ref('main','project/docs'),ref('other','project')],hit:p=>!!p.groupParent||!!p.groupPartner},
];
const exact: Rule[] = [
  {name:'none',refs:[],hit:()=>false},
  {name:'alpha',refs:[ref('main','project/alpha.md')],hit:p=>!!p.alpha},
  {name:'beta+root',refs:[ref('main','project/beta.markdown'),ref('main','INDEX.md')],hit:p=>!!p.beta||!!p.solo},
  {name:'root+other-alpha',refs:[ref('main','INDEX.md'),ref('other','project/alpha.md')],hit:p=>!!p.solo||p.id==='same-path-other-root'},
];
const prepared = new Map<string,SharePolicy>();
beforeAll(async()=>{
  // Every combination is parsed from a distinct real YAML fixture, no fabricated snapshots.
  for(const folder of folders)for(const added of exact)for(const denied of exact){
    const id = [folder.name,added.name,denied.name].join('_');
    const file=path.join(dir,id+'.yaml');
    await writeFile(file,stringify({...base(),enabled:true,folders:folder.refs,files:added.refs,excludeFiles:denied.refs.map(item=>({...item}))}));
    prepared.set(id,await new LanPolicy(file).read());
  }
});
for(const folder of folders)for(const added of exact)for(const denied of exact)for(const probe of probes){
  const id = [folder.name,added.name,denied.name].join('_');
  it('visibility: folders='+folder.name+' files='+added.name+' exceptions='+denied.name+' document='+probe.id,()=>{
    const saved = prepared.get(id)!;
    expect(allows(saved,probe.root,probe.filename)).toBe((folder.hit(probe)||added.hit(probe))&&!denied.hit(probe));
  });
}
