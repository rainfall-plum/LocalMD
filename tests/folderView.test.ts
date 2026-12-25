import {describe,expect,it} from 'vitest'
import {folderAt,folderChildren,generationNotice,historyAddress,sameFolder} from '../web/folderView'
import {reorder,sortTreeRows} from '../web/treeOrder'
import type {Catalog,Entry} from '../web/api'
const doc=(docId:string,path:string,meta:Partial<Entry>={}):Entry=>({docId,rootId:'lib',path,mtimeNs:'1',size:20,access:'edit',...meta})
const root={id:'lib',path:'D:/Documents/notes',online:true,access:'edit' as const,folderId:'root-id'}
const catalog:Catalog={roots:[root],docs:[doc('b','Parent/b.md'),doc('a','Parent/A.md'),doc('n','Parent/Child/Inner.md'),
  doc('idx','Parent/Parent.md',{access:'read',generatedIndex:true,generatedFolderId:'parent'})],folders:[
  {rootId:'lib',path:'Parent',folderId:'parent'},{rootId:'lib',path:'Parent/Child',folderId:'child'},{rootId:'lib',path:'Parent/Empty',folderId:'empty'}]}
const at=(location={root:'lib',path:'Parent'})=>folderAt(catalog,location)!
describe('readonly directory view',()=>{
  it('lists immediate visible directories/files once, hides its own generated entity and sorts naturally like the sidebar',()=>{
    const v=at();expect(v.title).toBe('Parent');expect(v.index?.docId).toBe('idx')
    const children=folderChildren(catalog,v,{})
    expect(children.map(x=>x.folder?.name??x.file?.docId)).toEqual(['Child','Empty','a','b'])
  })
  it('shares actual mixed sibling order, but leaves new children at the end',()=>{
    expect(folderChildren(catalog,at(),{'in:lib/Parent':['f:b','d:lib/Parent/Empty','f:idx','f:a']}).map(x=>x.folder?.name??x.file?.docId)).toEqual(['b','Empty','a','Child'])
  })
  it('orders distinct collation-equivalent sibling names independently of insertion or mtime order',()=>{
    const names=['2.md','Á.md','02.md','A.md'],files=names.map((name,i)=>doc(name,'Parent/'+name,{mtimeNs:String(i+1)}))
    const first={...catalog,docs:files},second={...catalog,docs:files.slice().reverse()}
    const order=(c:Catalog)=>folderChildren(c,folderAt(c,{root:'lib',path:'Parent'})!,{}).filter(x=>x.file).map(x=>x.file!.docId)
    expect(order(first)).toEqual(['02.md','2.md','A.md','Á.md'])
    expect(order(second)).toEqual(order(first))
  })
  it('never follows the old path when a new physical directory appears there',()=>{
    const renamed:Catalog={...catalog,folders:[{rootId:'lib',path:'Changed',folderId:'parent'},{rootId:'lib',path:'Parent',folderId:'new'}]}
    expect(folderAt(renamed,{root:'lib',path:'Parent',folderId:'parent'})?.path).toBe('Changed')
    expect(folderAt({...renamed,folders:[{rootId:'lib',path:'Parent',folderId:'new'}]},{root:'lib',path:'Parent',folderId:'parent'})).toBeUndefined()
    expect(sameFolder({root:'lib',path:'Parent',folderId:'parent'},{root:'lib',path:'Parent'})).toBe(false)
  })
  it('does not mistake a moved managed file for the index of a different directory',()=>{
    const moved:Catalog={...catalog,docs:catalog.docs.map(d=>d.docId==='idx'?{...d,path:'Parent/Child/Parent.md'}:d)}
    const parent=folderAt(moved,{root:'lib',path:'Parent'})!,child=folderAt(moved,{root:'lib',path:'Parent/Child'})!
    expect(parent.index).toBeUndefined();expect(parent.boundIndex?.docId).toBe('idx');expect(parent.issue).toContain('不在原目录')
    expect(child.index).toBeUndefined();expect(child.boundIndex).toBeUndefined()
  })
  it('derives root title from real directory and disables creation without verified identity or write access',()=>{
    expect(folderAt(catalog,{root:'lib',path:''})).toMatchObject({title:'notes',writable:true,folderId:'root-id'})
    expect(folderAt({...catalog,roots:[{...root,access:'read'}]},{root:'lib',path:'Parent'})?.writable).toBe(false)
    expect(folderAt({...catalog,folders:[]},{root:'lib',path:'Parent'})?.writable).toBe(false)
    expect(folderChildren(catalog,{...at(),online:false},{})).toEqual([])
  })
  it('describes recursive generation success and partial failure without claiming discarded writes',()=>{
    const good=generationNotice({generated:true,indexDocId:'idx',createdCount:4,skippedCount:2,failures:[],complete:true})
    expect(good).toEqual({error:false,text:'目录索引生成完成：生成 4 个，跳过 2 个。'})
    const partial=generationNotice({generated:true,indexDocId:'idx',createdCount:3,skippedCount:1,failures:[{root:'lib',path:'Parent/Conflict',code:'COLLISION',message:'已有同名普通文档，未覆盖。' }],complete:false})
    expect(partial.error).toBe(true);expect(partial.text).toContain('生成 3 个，跳过 1 个，失败 1 个')
    expect(partial.text).toContain('lib/Parent/Conflict：已有同名普通文档，未覆盖。')
    const truncated=generationNotice({generated:true,createdCount:4,skippedCount:3,failedCount:125,failuresTruncated:true,complete:false,failures:[{root:'lib',path:'X',code:'COLLISION',message:'同名'}]})
    expect(truncated.text).toContain('失败 125 个');expect(truncated.text).toContain('另 124 个目录未完成')
  })
  it('does not persist/resolve unverified or malformed history metadata',()=>{
    expect(historyAddress({root:'lib',path:'Parent'})).toBeUndefined()
    expect(historyAddress({root:'lib',path:'Parent',folderId:'parent'})).toEqual({root:'lib',path:'Parent',folderId:'parent'})
    expect(historyAddress({root:1,path:'Parent',folderId:'parent'})).toBeUndefined()
  })
  it('idx fixed first irrespective of stored rank, never accepted as a pointer/keyboard drag endpoint',()=>{
    const rows=catalog.docs.filter(d=>d.path.split('/').length===2).map(file=>({file,key:file.docId,depth:1}))
    const order={'in:lib/Parent':['f:a','f:b','f:idx']}
    const rendered=sortTreeRows(rows.slice(),order)
    expect(rendered.map(x=>x.key)).toEqual(['idx','a','b'])
    expect(reorder(rendered,'f:idx','f:a',false,order)).toBeUndefined()
    expect(reorder(rendered,'f:a','f:idx',false,order)).toBeUndefined()
    expect(reorder(rendered,'f:b','f:a',false,order)?.['in:lib/Parent']).toEqual(['f:b','f:a'])
  })
})
