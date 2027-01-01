import {describe,expect,it} from 'vitest'
import type {Catalog,Entry} from '../web/api'
import {buildTree,folderKeys,rowsOf,siblingsOf,type Row,type Tree} from '../web/sidebarTree'
import {groupOf,itemId,sortTreeRows,compareTreeNames as compare,type Order} from '../web/treeOrder'
function baseline(trees:Map<string,Tree>,key:string,order:Order){
  // Independent copy of the prior event handler/full traversal.
  const all=new Set<string>(),result:Row[]=[]
  for(const root of trees.values())folderKeys(root,all)
  const folder=(dir:Tree,depth:number):Row=>({key:dir.key,dir,depth,expanded:all.has(dir.key)})
  function visit(rows:Row[]){
    for(const row of sortTreeRows(rows,order)){
      result.push(row)
      if(!('dir' in row)||!row.expanded)continue
      const depth=row.depth+1
      const folders=[...row.dir.children.values()].sort((a,b)=>compare(a.label,b.label))
      const files=[...row.dir.docs].sort((a,b)=>compare(a.path,b.path))
      visit([...folders.map(dir=>folder(dir,depth)),...files.map(file=>({key:file.docId,file,depth}))])
    }
  }
  visit(Array.from(trees.values(),tree=>folder(tree,0)))
  return result.filter(row=>groupOf(row)==='in:'+key&&!('file' in row&&row.file.generatedIndex))
}
function fixture(n:number):Catalog{
  const roots=[{id:'notes',path:'D:/notes',online:true,access:'edit' as const},{id:'notes2',path:'D:/notes2',online:false,access:'read' as const}]
  const docs:Entry[]=[],folders:NonNullable<Catalog['folders']>=[]
  function put(rootId:string,path:string,generatedIndex?:true){
    docs.push({docId:'file'+docs.length,rootId,path,mtimeNs:String(100+docs.length),size:1,access:'read',generatedIndex})
  }
  for(const r of roots){
    for(let i=0;i<n;i++){
      const dir='组'+i+'/同名'
      folders.push({rootId:r.id,path:dir+'/empty'},{rootId:r.id,path:dir+'/02'},{rootId:r.id,path:dir+'/2'})
      for(const file of ['2.md','02.md','A.md','a.md','Á.md','空间 名称.md','子目录\\extra.md','sub/文件.md'])put(r.id,dir+'/'+file)
      put(r.id,dir+'/同名.md',true)
    }
    put(r.id,'root.md')
  }
  return {roots,docs,folders}
}
function proof(a:Row[],b:Row[]){
  expect(a.map(x=>[itemId(x),groupOf(x),x.depth,'dir' in x?x.expanded:undefined])).toEqual(b.map(x=>[itemId(x),groupOf(x),x.depth,'dir' in x?x.expanded:undefined]))
  for(let i=0;i<a.length;i++){
    const x=a[i],y=b[i]
    expect('dir' in x?x.dir:x.file).toBe('dir' in y?y.dir:y.file)
  }
}
describe('direct directory siblings',()=>{
  it('matches old full traversal on every folder and order policy, including unknown/empty keys and generated fixed items',()=>{
    const tree=buildTree(fixture(13)),all=new Set<string>()
    for(const root of tree.values())folderKeys(root,all)
    const rows=rowsOf(tree,all,{}),reverse:Order={}
    for(const row of rows){const group=groupOf(row);(reverse[group]??=[]).unshift(itemId(row))}
    const mixed=Object.fromEntries(Object.entries(reverse).map(([k,v])=>[k,['missing',...v.filter((_,i)=>i%2===0),v[0]]]))
    for(const order of [{},reverse,mixed])for(const key of [...all,'unknown','notes/unknown','notes2/组0/empty/unknown'])proof(siblingsOf(tree,key,order),baseline(tree,key,order))
  })
})
