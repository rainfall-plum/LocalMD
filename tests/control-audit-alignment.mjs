// Geometry post-processing of the same browser observations (not a static source lint).
import fs from 'node:fs'
import {gunzipSync} from 'node:zlib'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../docs/controls-audit/',import.meta.url))
const results=[]
for(const phase of ['before','after','extra-after']){const dir=path.join(root,phase);if(!fs.existsSync(dir))continue;for(const cell of fs.readdirSync(dir)){const file=path.join(dir,cell,'geometry.json.gz');if(!fs.existsSync(file))continue;
 const shots=JSON.parse(gunzipSync(fs.readFileSync(file)));for(const row of shots)for(const f of row.frames){
  const group=(name,items,wrap=false)=>{if(items.length<2)return;const list=items.filter(c=>c.inView&&c.rect[2]>0&&c.rect[3]>0),lines=[]
   for(const c of list){let l=wrap&&lines.find(ln=>Math.abs(ln[0].rect[1]-c.rect[1])<8);if(!wrap)l=lines[0];if(!l){l=[];lines.push(l)}l.push(c)}
   for(const line of lines){if(line.length<2)continue;const y=line.map(c=>c.rect[1]+c.rect[3]/2);const off=+(Math.max(...y)-Math.min(...y)).toFixed(2);const a=line.slice().sort((a,b)=>a.rect[0]-b.rect[0]);const gaps=a.slice(1).map((b,i)=>+(b.rect[0]-a[i].rect[0]-a[i].rect[2]).toFixed(2));
    results.push({phase,cell,state:row.state,depth:f.depth,name,count:a.length,centerSpread:off,gaps,overlap:gaps.some(v=>v< -1),misalignment:off>1.01})}
  }
  group('三种编辑模式',f.controls.filter(c=>['所见即所得','即时渲染','分屏预览'].includes(c.name)))
  group('历史/更多',f.controls.filter(c=>['版本历史','更多'].includes(c.name)&&c.key.startsWith('.document-bar ')))
  group('iframe 工具栏图标',f.controls.filter(c=>c.key.startsWith('.vditor-toolbar__item ')&&c.icon),true)
  const lastTab=row.state==='many-tabs'&&f.depth===0&&f.scrollers.find(s=>s.key.includes('tabs'));if(lastTab)results.push({phase,cell,state:row.state,name:'标签滚动到末端',scroll:lastTab,maxMatches:Math.abs(lastTab.max[0]-(lastTab.extents[0]-lastTab.extents[1]))<=1});
 }}}
const compact={};for(const p of ['before','after','extra-after']){const d=results.filter(v=>v.phase===p);compact[p]={lineGroups:d.filter(x=>x.centerSpread!==undefined).length,offsetGt1:d.filter(x=>x.misalignment).length,overlaps:d.filter(x=>x.overlap).length,tabEnd:d.filter(x=>x.maxMatches===true).length,tabEndNotReached:d.filter(x=>x.maxMatches===false).length}}
fs.writeFileSync(path.join(root,'alignment.json'),JSON.stringify({summary:compact,observations:results}));console.log(JSON.stringify(compact))
