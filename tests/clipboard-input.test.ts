import {describe,it,expect,beforeAll,vi} from 'vitest'
import sharp from 'sharp'
import {captureClipboard,clipboardPictures,rasterPicture,supplementalPicture,unmatchedClipboardPictures} from '../editor/clipboard-input'
import * as pictures from '../editor/clipboard-pictures'

let png:Uint8Array<ArrayBuffer>,jpeg:Uint8Array<ArrayBuffer>
beforeAll(async()=>{
  const create={width:13,height:7,channels:3 as const,background:'#2389d1'}
  png=Uint8Array.from(await sharp({create}).png().toBuffer())
  jpeg=Uint8Array.from(await sharp({create}).jpeg().toBuffer())
})
function data(formats:Record<string,string>,files:File[]=[],items:File[]=[]){
  return {files,types:Object.keys(formats),getData:(key:string)=>formats[key]||'',
    items:items.map(f=>({kind:'file',type:f.type,getAsFile:()=>f}))} as unknown as DataTransfer
}
const pic=(bytes:Uint8Array,kind='png')=>'{\\pict\\'+kind+'blip '+Buffer.from(bytes).toString('hex')+'}'
const rtf=(body:string)=>'{\\rtf1 A '+body+' B}'
const make=(type='',bytes=png)=>new File([bytes],'sample.png',{type})

describe('clipboard format capture and image selection',()=>{
  it('snapshots strings, file items and the local literal before access expires',async()=>{
    const formats={'text/plain':'one','text/html':'<p>two</p>','application/rtf':rtf(pic(png)),
      'text/markdown':'**three**','application/x-localmd-list-literal-gt':'1'}
    const item=make('application/octet-stream'),dt=data(formats,[],[item])
    const captured=captureClipboard(dt)
    Object.assign(dt,{getData:()=>{throw Error('expired')},items:[],files:[]})
    expect(captured).toMatchObject({plain:'one',html:'<p>two</p>',markdown:'**three**',rtf:formats['application/rtf'],files:[item]})
    expect(captured.getData('application/x-localmd-list-literal-gt')).toBe('1')
    expect((await clipboardPictures(captured)).images).toHaveLength(1)
  })
  it('pairs overlapping item and file views without losing repeated occurrences',()=>{
    const f=make()
    expect(captureClipboard(data({},[f],[make(),make()])).files).toHaveLength(2)
    expect(captureClipboard(data({},[f,f],[make(),make()])).files).toHaveLength(2)
  })
  it.each(['','application/octet-stream','image/jpeg','image/png'])('sniffs instead of trusting %s',async type=>{
    const result=await rasterPicture(make(type))
    expect(result?.type).toBe('image/png')
    expect(new Uint8Array(await result!.arrayBuffer())).toEqual(png)
  })
  it('rejects fake, empty, unreadable and oversize files before upload',async()=>{
    for(const f of [new File(['not a picture'],'a',{type:'image/png'}),new File([],'empty'),
      {size:123,slice(){throw Error('expired')}},{size:64*1024*1024+1}]){
      expect(await rasterPicture(f as File)).toBeUndefined()
    }
  })
  it('matches only actual identical bytes across RTF and files',async()=>{
    const f=make(),other=png.slice();other[other.length-17]^=1
    const input=captureClipboard(data({'text/rtf':rtf(pic(png))},[f]))
    expect(await clipboardPictures(input)).toMatchObject({conflict:false,rejected:false,images:[{type:'image/png'}]})
    const result=await clipboardPictures({...input,files:[make('',other)]})
    expect(result.conflict).toBe(true);expect(result.images).toHaveLength(2)
  })
  it('recovers RTF despite an unusable file, and refuses ambiguous single supplements',async()=>{
    const sample=captureClipboard(data({'text/rtf':rtf(pic(jpeg,'jpeg'))},[new File(['fake'],'a')]))
    expect((await supplementalPicture(sample))?.type).toBe('image/jpeg')
    expect(await supplementalPicture({...sample,files:[make()]})).toBeUndefined()
    expect(await supplementalPicture({...sample,files:[],rtf:rtf(pic(png)+pic(png))})).toBeUndefined()
  })
  it('returns safe URL text without resolving other schemes',()=>{
    const source='file:///C:/example.png\r\n#c\r\nhttps://example.test/a\r\nblob:opaque\r\njavascript:abc\r\nhttps://a:b@example.test/'
    expect(captureClipboard(data({'text/uri-list':source})).urls).toBe('https://example.test/a')
  })
  it('bounds candidate counts before materializing image bytes',async()=>{
    const sample=captureClipboard(data({},Array(65).fill(make())))
    await expect(clipboardPictures(sample)).rejects.toThrow('分段')
  })

  it('keeps readable flavours when another string, FileList or a file item fails',async()=>{
    const dt=data({'text/plain':'body','text/html':'bad','text/rtf':'broken','application/rtf':rtf(pic(jpeg,'jpeg'))})
    Object.defineProperties(dt,{
      files:{get(){throw new Error('expired files')}},
      items:{value:[{kind:'file',getAsFile(){throw new Error('expired item')}},
        {kind:'file',getAsFile(){return make('')}}]},
      getData:{value:(name:string)=>{
        if(name==='text/html'||name==='text/rtf')throw new Error('unavailable')
        return {'text/plain':'body','application/rtf':rtf(pic(jpeg,'jpeg'))}[name as 'text/plain'|'application/rtf']??''
      }}
    })
    const input=captureClipboard(dt)
    expect(input).toMatchObject({plain:'body',html:'',rtf:rtf(pic(jpeg,'jpeg')),fileReadError:true})
    const result=await clipboardPictures(input)
    expect(result).toMatchObject({conflict:true,rejected:true,images:[{type:'image/png'},{type:'image/jpeg'}]})
  })
  it('retains the other RTF MIME when one has malformed images',async()=>{
    const dt=data({'text/rtf':'{\\rtf1 {\\pict\\pngblip 00}}','application/rtf':rtf(pic(jpeg,'jpeg'))})
    expect((await clipboardPictures(captureClipboard(dt))).images.map(x=>x.type)).toEqual(['image/jpeg'])
  })
  it('combines RTF and partial native views with exact repetitions intact',async()=>{
    const one=data({'text/rtf':rtf(pic(png)+pic(jpeg,'jpeg')+pic(png))},[make('image/png')])
    const joined=await clipboardPictures(captureClipboard(one))
    expect(joined.conflict).toBe(true)
    expect(await Promise.all(joined.images.map(f=>f.arrayBuffer().then(b=>Buffer.from(b).toString('hex'))))).toEqual([png,jpeg,png].map(b=>Buffer.from(b).toString('hex')))
  })
  it('matches repeated occurrences by immutable identity or full bytes and keeps unmatched order',async()=>{
    const a=make('image/png'),b=make('image/png',png.map((v,i)=>i===20?v^1:v)),
      c=make('image/png',png.map((v,i)=>i===20?v^2:v))
    expect(await unmatchedClipboardPictures([a,b,c,a],[make('image/png'),c])).toEqual([b,a])
    const cloned=make('image/png')
    expect(await unmatchedClipboardPictures([b,a,cloned],[a])).toEqual([b,cloned])
    expect(await unmatchedClipboardPictures([a,a],[make('image/png'),make('image/png')])).toEqual([])
    expect(await unmatchedClipboardPictures([a],[make('image/png',png.map((v,i)=>i===png.length-1?v^1:v))])).toEqual([a])
  })
  it('never re-reads equal-size candidates for each unrelated image, even when every digest bucket is distinct',async()=>{
    const makeDistinct=(start:number)=>Array.from({length:32},(_,i)=>new File([Uint8Array.of(start+i,2,3,4)],'x.png',{type:'image/png'}))
    const a=makeDistinct(0),b=makeDistinct(64),spies=[...a,...b].map(f=>vi.spyOn(f,'arrayBuffer'))
    expect(await unmatchedClipboardPictures(a,b)).toEqual(a)
    expect(spies.reduce((sum,s)=>sum+s.mock.calls.length,0)).toBeLessThanOrEqual(a.length+b.length)
  })
  it('rejects over-limit combined candidate lists rather than accepting a shortened subset',async()=>{
    const files=Array(64).fill(make('image/png')),input=captureClipboard(data({'application/rtf':rtf(pic(jpeg,'jpeg'))},files))
    await expect(clipboardPictures(input)).rejects.toThrow()
    await expect(unmatchedClipboardPictures([make('image/png')],Array(65).fill(make('image/png')))).rejects.toThrow()
    await expect(unmatchedClipboardPictures([{size:64*1024*1024+1} as File],[])).rejects.toThrow()
  })
  it('rejects an additional distinct file after a one-image HTML plan, accepts only an exact alternative',async()=>{
    // Exercise the asynchronous supplement decision independently of HTML
    // parsing (which the browser fixtures cover).
    const decoded=make('image/png'),spy=vi.spyOn(pictures,'pictureFragment').mockReturnValue({
      count:1,hasText:false,missing:[],complete:()=>({files:[decoded],pure:true,render:()=>''})
    } as ReturnType<typeof pictures.pictureFragment>)
    try{
      const html={'text/html':'<img src="data:image/png;base64,test">'}
      expect(await supplementalPicture(captureClipboard(data(html,[make('image/png')])))).toBe(decoded)
      expect(await supplementalPicture(captureClipboard(data(html,[make('image/jpeg',jpeg)])))).toBeUndefined()
      expect(await supplementalPicture(captureClipboard(data(html,[make('image/png'),make('image/png')])))).toBeUndefined()
    }finally{spy.mockRestore()}
  })

})
