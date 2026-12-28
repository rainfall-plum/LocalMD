import {describe,it,expect} from 'vitest'
import {trailingPicturePath,insertSeparatedSourcePictures} from '../editor/clipboard-block-range'
import {captureClipboard} from '../editor/clipboard-input'
import {nothingToPaste,planPartialPaste} from '../editor/clipboard-partial'
import {addSeparatePictures,type PictureFragment} from '../editor/clipboard-pictures'
import {clipboardRtfImages} from '../editor/clipboard-rtf'
const png=(name:string)=>new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0)],name,{type:'image/png'})
const broken=()=>new File(['not a PNG'],'wrong.png',{type:'image/png'})
const input=(plain:string,files:File[]=[])=>captureClipboard({files,types:['text/plain'],items:[],getData:()=>plain} as unknown as DataTransfer)
const prepare=(plain:string,files:File[]=[])=>planPartialPaste(input(plain,files),plain,()=>{throw new Error('unexpected HTML')})
describe('non-interrupting partial clipboard paste',()=>{
  it('excludes unreadable attachments while preserving independent text',async()=>{
    const result=await prepare('A\nB',[broken()])
    expect(result).toMatchObject({plain:'A\nB',notice:expect.any(String)})
  })
  it('does not substitute a clipboard placeholder or filename for absent pixels',async()=>{
    for(const text of ['','image','wrong.png',' \n','\ufffc','file:///C:/qa/img.png','cid:photo@qa','blob:null/test','file:///QA/a\nfile:///QA/b'])expect(await prepare(text,[broken()])).toEqual({notice:nothingToPaste})
  })
  it('retains known text once and appends usable independent pictures',async()=>{
    const a=png('A.png'),b=png('B.png'),{fragment}=await prepare('First\nSecond',[a,broken(),b])
    expect(fragment?.files).toEqual([a,b]);expect(fragment?.notice).toContain('末尾')
    expect(fragment!.render(['1','2'])).toBe('First\nSecond\n\n![A](1)\n\n![B](2)')
  })
  it('keeps later successes when a previous upload failed, without shifting path slots',async()=>{
    const {fragment}=await prepare('Words',[png('A.png'),png('B.png'),png('C.png')])
    expect(fragment!.render(['a','','c'])).toBe('Words\n\n![A](a)\n\n![C](c)')
    expect(fragment!.render(['','',''])).toBe('Words')
  })
  it('leaves nothing to insert if an image-only paste cannot save any image',async()=>{
    const {fragment}=await prepare('image',[png('A.png')]);expect(fragment?.pure).toBe(true)
    expect(fragment?.notice).toBeUndefined();expect(fragment!.render([''])).toBe('')
  })
  it('drops only the failed occurrence in a separate group without changing the known layout',()=>{
    const f:PictureFragment={files:[png('Embedded.png')],pure:false,render:([path])=>'Alpha'+(path?' ![inside]('+path+')':'')+' Bravo'}
    const result=addSeparatePictures(f,[png('Other1.png'),png('Other2.png')],'after')
    expect(result.render(['embedded','','last'])).toBe('Alpha ![inside](embedded) Bravo\n\n![Other2](last)')
  })
  it('retains validated raster groups around a damaged one only when the caller disables positional matching',()=>{
    const jpg='ffd8ff000000000000000000ffd9'
    const data='{\\rtf1 {\\pict\\jpegblip '+jpg+'}{\\pict\\pngblip 0000}{\\pict\\jpegblip '+jpg+'}}'
    let damaged=0
    expect(clipboardRtfImages(data)).toEqual([])
    expect(clipboardRtfImages(data,()=>damaged++).map(f=>f.type)).toEqual(['image/jpeg','image/jpeg'])
    expect(damaged).toBe(1)
  })
})

describe('trailing picture caret in mixed Markdown',()=>{
  it('identifies only the final standalone image reference from this paste',()=>{
    const path='img%281%29.png#localmd-scale=85',image='![name]('+path+')'
    expect(trailingPicturePath('A\n\n'+image+'\n',[path])).toBe(path)
    for(const value of ['A '+image,'\`'+image+'\`',image+image,image+' after',image+'\n'+image.replace(path,'else.png')])
      expect(trailingPicturePath(value,[path])).toBeUndefined()
  })
  it.each(['','\n','\n\n','\n\n\n','NEXT','\nNEXT','\n\nNEXT'])('reuses existing line breaks before %j and keeps the cursor on the following line',after=>{
    const md='A\n\n![name](img)',area={value:'LEFT'+after,selectionStart:4,selectionEnd:4,
      setSelectionRange(start:number,end:number){this.selectionStart=start;this.selectionEnd=end}}
    insertSeparatedSourcePictures(area as HTMLTextAreaElement,md,true,s=>{
      area.value=area.value.slice(0,4)+s+after;area.selectionStart=area.selectionEnd=4+s.length
    })
    const edge='LEFT\n\n'+md+'\n\n'
    expect(area.value.slice(0,area.selectionEnd)).toBe(edge)
    expect(area.value.slice(area.selectionEnd)).toBe(after.replace(/^\n{0,2}/,''))
  })
})
