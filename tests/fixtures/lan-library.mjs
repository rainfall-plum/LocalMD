// Synthetic data and independent visibility oracle for the LAN read-only acceptance suite.
import { mkdir, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'
export const rootNames=['资料','参考','Archive']
const names=['入门.md','交接清单.markdown','Draft notes.md','第三季（样刊）.md','example.v2.md','多人编辑说明.md','Mixed_读者123.md','阅读📚.md','LONG-file-name-for-the-sidebar-width-check-0123456789.md','计算 #7.md']
const locations=['目录/发布','目录/发布/子组','目录/发布/子组/资料','目录/发布中','未公布/样刊','未公布/工作记录']
export const ref=d=>({root:d.root,path:d.rel})
export const key=(root,rel)=>JSON.stringify([root,rel])
export async function makeAtlas(dir){
  const docs=[]
  for(let r=0;r<rootNames.length;r++){
    const root=rootNames[r],home=path.join(dir,'roots',root)
    for(let f=0;f<locations.length;f++){
      await mkdir(path.join(home,locations[f]),{recursive:true})
      await copyFile(new URL('./layout-swatch.png',import.meta.url),path.join(home,locations[f],'swatch.png'))
      for(let n=0;n<names.length;n++){
        const file=names[n],rel=locations[f]+'/'+file,marker='FIXTURE-'+r+'-'+f+'-'+n
        const text=['# '+marker,'可公开的排版示例。','## 目录与正文','![合成色样](swatch.png)','- [ ] 阅读核对\n- [x] 已试验','> 引用：'+marker,'- 表格\n- 引用\n- 清单','| 列一 | 列二 |\n| --- | --- |\n| '+marker+' | 已验证用例 |','```js\n// '+marker+'\nconst example = 2;\n```','结尾 '+marker].join('\n\n')+'\n'
        const abs=path.join(home,rel);await writeFile(abs,text)
        docs.push({r,f,n,root,file,rel,abs,marker,text})
      }
    }
  }
  return docs
}
export function phases(docs){
 const base={version:1,enabled:true,files:[],folders:[],excludeFiles:[]}
 const explicit=d=>d.n===(d.f+d.r)%10
 const folderGroup=d=>d.r===0?d.f<3:d.r===1?d.f===3:d.f>=4
 const complementary=d=>d.r===0?d.f>=3:d.r===1?d.f!==3:d.f<4
 const chosen=docs.filter(explicit).map(ref)
 const folderListFor=(fn)=>docs.filter(d=>d.n===0&&fn(d)).map(d=>({root:d.root,path:locations[d.f]}))
 // Different instructions are used to construct each policy and each expected matrix;
 // the oracle never calls the production matcher and does not infer expectations from the HTTP response.
 return [
  {name:'empty-enabled',policy:base,visible:()=>false},
  {name:'explicit-across-roots',policy:{...base,files:chosen},visible:explicit},
  {name:'folder-inheritance',policy:{...base,files:chosen,folders:[
   {root:rootNames[0],path:'目录/发布'},{root:rootNames[1],path:'目录/发布中'},{root:rootNames[2],path:'未公布'}]},visible:d=>explicit(d)||folderGroup(d)},
  {name:'per-file-exceptions',policy:{...base,files:chosen,folders:folderListFor(folderGroup),
   excludeFiles:docs.filter(d=>(folderGroup(d)||explicit(d))&&d.n%3===0).map(ref)},visible:d=>(explicit(d)||folderGroup(d))&&d.n%3!==0},
  {name:'folder-exchange',policy:{...base,folders:folderListFor(complementary)},visible:complementary},
  {name:'single-revocation',policy:{...base,files:docs.filter(d=>d.n===6&&d.f%2===0).map(ref)},visible:d=>d.n===6&&d.f%2===0},
 ]
}
