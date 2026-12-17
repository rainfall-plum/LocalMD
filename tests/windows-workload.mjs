
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';

assert.equal(process.platform, 'win32', 'Windows launcher test');
const base = await mkdtemp(path.join(tmpdir(), 'LocalMD-load-'));
const root = path.join(base, '中文 目录');
const config = path.join(base, '隔离配置.yaml');
const appData = path.join(base, 'appdata');
await mkdir(root);
await mkdir(appData);
const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const expected = 10020;
const keepSeconds = Number(process.env.LOCALMD_SOAK_SECONDS ?? 0);
assert.ok(Number.isInteger(keepSeconds) && keepSeconds >= 0 && keepSeconds <= 7200);
await writeFile(config, stringify({
  roots: [{ id: 'fixture', path: root, access: 'edit' }],
  server: { port },
  storage: { stateDir: path.join(base, 'state'), imageDir: path.join(base, 'images') },
  scan: { reconcileSeconds: 30, settleMs: 150 },
  plantuml: { enabled: false },
}));
const batch=process.argv.includes('--bat');
const exe=batch
  ? path.join(process.env.SystemRoot,'System32','cmd.exe')
  : path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const args=script=>batch
  ? ['/d','/s','/c',script==='start.ps1'?'start.bat':'stop.bat']
  : ['-NoLogo','-NoProfile','-NonInteractive','-File',path.resolve(script)];
const env = { ...process.env, LOCALMD_CONFIG: config, LOCALMD_NO_BROWSER: '1', LOCALAPPDATA: appData };
const ps = script => promisify(execFile)(exe, args(script), { env, timeout: 12000, windowsHide: true });
let processHandle, processDone, logs = '';
async function until(fn, ms, label) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (await fn()) return;
    await delay(150);
  }
  throw new Error(label + '\n' + logs);
}
async function health() {
  try { return (await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1000)})).ok; } catch { return false; }
}
try {
  for (let folder=0; folder<20; folder++) {
    const dir=path.join(root,'分组 '+folder);
    await mkdir(dir);
    for(let block=0; block<501; block+=50) {
      await Promise.all(Array.from({length:Math.min(50,501-block)},(_,i)=>
        writeFile(path.join(dir,'文档 '+(i+block)+(i%2 ? '.MD':'.markdown')),'# 文件 '+(i+block)+'\n')));
    }
  }

  // The launcher health probe proves the real process is up, not that it
  // indexed every file. Verify the actual catalog API on the same corpus.
  const { createServer: createApp } = await import('../dist/server/server.js');
  const { loadConfig } = await import('../dist/server/config.js');
  const scanStart=performance.now();
  const scanConfig=loadConfig(config);
  scanConfig.scan.reconcileSeconds=2;
  const app=await createApp(scanConfig);
  try {
    const headers={host:'127.0.0.1:'+port,origin};
    const ticket=new URL(app.ticket()).hash.slice(1);
    const session=await app.app.inject({method:'POST',url:'/api/session',headers,payload:{ticket}});
    assert.equal(session.statusCode,200);
    headers.cookie=session.cookies[0].name+'='+session.cookies[0].value;
    async function catalog(){
      const response=await app.app.inject({method:'GET',url:'/api/catalog',headers});
      assert.equal(response.statusCode,200);
      return response.json().docs;
    }
    const docs=await catalog();
    assert.equal(docs.length,expected);
    assert.equal(new Set(docs.map(d=>d.docId)).size,expected);
    assert.ok(docs.every((d,i)=>i===0||BigInt(docs[i-1].mtimeNs)>=BigInt(d.mtimeNs)));
    const folder=path.join(base,'待拖入');
    await mkdir(folder);
    await writeFile(path.join(folder,'新.md'),'# 新文件');
    await rename(folder,path.join(root,'拖入目录'));
    await until(async()=>(await catalog()).some(d=>d.path==='拖入目录/新.md'),8000,'整目录拖入未被发现');
    console.log(JSON.stringify({checks:'catalog count, mtime ordering and live folder import',documents:docs.length,ms:Math.round(performance.now()-scanStart)}));
    const moved=path.join(base,'外部暂时移动');
    await rename(root,moved);
    await until(async()=>(await catalog()).length===0,10000,'离线目录仍暴露旧索引');
    await rename(moved,root);
    await until(async()=>(await catalog()).length===expected+1,12000,'目录返回后未恢复索引');
    console.log(JSON.stringify({checks:'offline root and recovery',documents:expected+1}));
  } finally { await app.close(); }

  const started=performance.now();
  processHandle=spawn(exe,args('start.ps1'),{env,windowsHide:true});
  processDone=once(processHandle,'exit');
  for (const stream of [processHandle.stdout,processHandle.stderr]) stream.on('data',b=>{logs=(logs+b.toString()).slice(-8000);});
  await until(async()=>{if(processHandle.exitCode!==null) throw new Error(logs);return health();},30000,'启动超时');
  console.log(JSON.stringify({checks:'fixture start',documents:expected,ms:Math.round(performance.now()-started),port}));
  const a=await ps('start.ps1');
  assert.equal(await health(),true);
  assert.equal(processHandle.exitCode,null);
  assert.ok(a.stdout.trim().length>0,'第二次启用有结果');
  const t=path.join(root,'拖入-临时');
  await mkdir(t);
  await writeFile(path.join(t,'晚于原文件.md'),'# 刚拖入');
  const next=path.join(root,'拖入-改名');
  await rename(t,next);
  // Health is polled during the workload; catalog count/order is verified
  // independently below using the same production server implementation.
  const soak=performance.now()+keepSeconds*1000;
  let rounds=0;
  while(performance.now()<soak){
    await writeFile(path.join(next,'晚于原文件.md'),'# 外部修改 '+rounds);
    await delay(1000);
    assert.equal(await health(),true);
    rounds++;
  }
  await ps('stop.ps1');
  await until(async()=>!(await health()),15000,'停止后端口仍在服务');
  const [code]=await processDone;
  assert.equal(code,0);
  console.log(JSON.stringify({checks:'reuse, stop, port release',soakSeconds:keepSeconds,rounds}));
} finally {
  if(processHandle && processHandle.exitCode===null){
    await ps('stop.ps1').catch(()=>{});
    await Promise.race([processDone,delay(8000)]);
  }
  if ((!processHandle || processHandle.exitCode!==null) &&
      path.dirname(base)===tmpdir() && path.basename(base).startsWith('LocalMD-load-'))
    await rm(base,{recursive:true,force:true,maxRetries:3});
}
