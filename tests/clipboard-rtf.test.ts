import {beforeAll,describe,expect,it} from 'vitest'
import sharp from 'sharp'
import {clipboardRtfImages} from '../editor/clipboard-rtf'
const doc=(body:string)=>'{\\rtf1\\ansi '+body+'}'
const pict=(type:string,bytes:string)=>'{\\pict\\'+type+'\\picw4\\pich3 '+bytes+'}'
let png:string,jpeg:string
beforeAll(async()=>{
  const src={create:{width:4,height:3,channels:3 as const,background:{r:23,g:62,b:91}}}
  png=(await sharp(src).png().toBuffer()).toString('hex')
  jpeg=(await sharp(src).jpeg().toBuffer()).toString('hex')
})
describe('clipboard RTF raster flavor',()=>{
  it('reads actual PNG and JPEG bytes in selection order without decoding text or fetching files',async()=>{
    const images=clipboardRtfImages(doc('A '+pict('pngblip',png.match(/.{1,32}/g)!.join('\r\n'))+' B '+pict('jpegblip',jpeg)+' C'))
    expect(images.map(f=>f.type)).toEqual(['image/png','image/jpeg'])
    expect(await Promise.all(images.map(async f=>Buffer.from(await f.arrayBuffer()).toString('hex')))).toEqual([png,jpeg])
  })
  it('uses only the preferred embedded Word shape, not its WMF fallback, metadata or formatting escapes',()=>{
    const shape='{\\*\\shppict{\\pict\\pngblip{\\*\\blipuid 0123abcd}\\picw4 '+png+'}}'
    const fallback='{\\nonshppict'+pict('wmetafile8','1234')+'}'
    const headers='{\\*\\listtable'+pict('pngblip',png)+'}'
    expect(clipboardRtfImages(doc(headers+'{\\b \\{hello\\}}'+shape+fallback+pict('jpegblip',jpeg))).map(f=>f.type)).toEqual(['image/png','image/jpeg'])
  })
  it('never returns a shortened image list for uncertain visible content',()=>{
    for(const invalid of [pict('wmetafile8',png),pict('pngblip','00'),pict('jpegblip',png),
      '{\\pict\\pngblip '+png+'d}', '{\\pict\\pngblip\\bin3 xxx}',
      '{\\nonshppict'+pict('jpegblip',jpeg)+'}', '{\\object fake}', '{\\pict\\pngblip https://clipboard.invalid/a.png}',
      '{\\pict\\pngblip '+png+'\\unexpected}', '{\\pict\\pngblip file://example}', '{\\v '+pict('pngblip',png)+'}',
      '{\\pict\\emfblip\\pngblip '+png+'}', '{\\*\\shppictnope}'+pict('pngblip','00')]){
      expect(clipboardRtfImages(doc(pict('pngblip',png)+invalid))).toEqual([])
    }
  })
  it('is bounded, all-or-nothing, rejects a truncated, unbalanced or non-RTF flavor',()=>{
    const p=pict('pngblip',png)
    for(const invalid of [doc(p).slice(0,-1),doc(p)+' junk', 'literal '+p,
      doc('{'.repeat(100)+p+'}'.repeat(100)),doc(p.repeat(65)),doc(p)+' '.repeat(16*1024*1024)])expect(clipboardRtfImages(invalid)).toEqual([])
  })
})
