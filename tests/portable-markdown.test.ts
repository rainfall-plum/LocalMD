import {describe,it,expect,beforeAll,vi} from 'vitest'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {exportPortableMarkdown,portableWarningText} from '../shared/portableMarkdown'
const require=createRequire(import.meta.url)
let render:(s:string)=>string
beforeAll(()=>{
  require('../node_modules/vditor/dist/js/lute/lute.min.js')
  const lute=(globalThis as unknown as {Lute:{New:()=>{SetHeadingID:(v:boolean)=>void;RenderJSON:(s:string)=>string}}}).Lute.New()
  lute.SetHeadingID(true);render=s=>lute.RenderJSON(s)
})
const fold='- `lmd:toggle` 折叠标题\n  - **子项**\n    - 深层\n  - ![图](./pic.png)'
const toc='<!-- localmd:toc:start -->\n\n- [H](#h)\n  - [小节](#小节)\n\n<!-- localmd:toc:end -->'
const ol='1. Parent\n   1. One<!-- localmd:ol:a -->\n   2. Two\n      1. 深<!-- localmd:ol:i -->\n      2. 两'
describe('source-witnessed portable markdown',()=>{
  it.each([
    ['fold only',fold,fold.replace('`lmd:toggle` ','')],
    ['loose paragraph fold','- `lmd:toggle` title\n\n  child','- title\n\n  child'],
    ['nested heading fold','- outer\n  - # `lmd:toggle` Head {explicit}\n    - nested','- outer\n  - # Head {explicit}\n    - nested'],
    ['nested folds + code','- `lmd:toggle` title\n  - `lmd:toggle` inside\n    ```bash\n    echo "a"\n    ```','- title\n  - inside\n    ```bash\n    echo "a"\n    ```'],
    ['author style','1. Parent\n   1. One<!-- localmd:ol:a -->\n   2. Two','1. Parent\n   1. One\n   2. Two'],
    ['nested ordinal styles','1. Parent\n   1. One<!-- localmd:ol:1 -->\n   2. Two\n      1. 深<!-- localmd:ol:i -->','1. Parent\n   1. One\n   2. Two\n      1. 深'],
    ['toc pair',toc+'\n\n# H\n\n## 小节',toc.replace('<!-- localmd:toc:start -->','').replace('<!-- localmd:toc:end -->','')+'\n\n# H\n\n## 小节'],
    ['mixed CRLF',fold.replaceAll('\n','\r\n')+'\r\n\r\n'+ol,fold.replace('`lmd:toggle` ','').replaceAll('\n','\r\n')+'\r\n\r\n'+ol.replace('<!-- localmd:ol:a -->','').replace('<!-- localmd:ol:i -->','')]
  ])('%s',(_name,source,expected)=>{
    const r=exportPortableMarkdown(source,{render})
    expect(r.text,JSON.stringify(r)).toBe(expected)
    expect(r.converted).toBeGreaterThan(0)
    expect(exportPortableMarkdown(r.text,{render}).text).toBe(r.text)
  })
  it('protects semantically different literal markers even beside real controls',()=>{
    const literal=[
      '```markdown\n'+fold+'\n'+ol+'\n'+toc+'\n```',
      '  text `lmd:toggle` demo', '- `lmd:toggle` only one line', '普通正文隔开列表',
      '  ``<!-- localmd:ol:i -->``', '> `lmd:toggle` standalone',
      '1. `lmd:toggle` ordered\n   - child',
      '- [x] `lmd:toggle` task\n  - child',
      '<!-- a user comment localmd:ol:a -->',
      '2. top-level <!-- localmd:ol:1 -->',
      '- root\n  1. first\n  2. second<!-- localmd:ol:a -->',
      'plain <!-- localmd:toc:start --> ordinary <!-- localmd:toc:end -->'
    ].join('\n\n')
    const s=literal+'\n\n'+fold
    expect(exportPortableMarkdown(s,{render}).text).toBe(literal+'\n\n'+fold.replace('`lmd:toggle` ',''))
  })
  it.each([
    '[](/dest)','[](/dest "title")','![alt](pic.png)','[![alt](pic.png)](/dest)',
    '[ ](/dest)','\u200b','<!-- comment -->'
  ])('does not hide a literal fold token before a title with no rendered text: %s',title=>{
    const source='- `lmd:toggle` '+title+'\n  - child'
    const r=exportPortableMarkdown(source,{render})
    expect(r.text).toBe(source);expect(r.converted).toBe(0)
  })
  it.each(['[label](/dest)','**title**','`title`','[`code`](/dest)','title ![alt](pic.png)','[image ![alt](pic.png)](/dest)'])('retains genuine visible-title fold conversion: %s',title=>{
    const source='- `lmd:toggle` '+title+'\n  - child'
    const r=exportPortableMarkdown(source,{render})
    expect(r.text).toBe('- '+title+'\n  - child');expect(r.converted).toBe(1)
  })
  it.each(['[附件](docs/guide.pdf)','![x][p]\n\n[p]: docs/x.png','[readme](README.md)','[attachment](<docs/x y.pdf>)','[p][a]\n\n[a]: <docs/x y.pdf>'])('warns about unchanged bare relative resource %s',source=>{
    const r=exportPortableMarkdown(source)
    expect(r.text).toBe(source);expect(r.warnings).toContain('relativeResources')
  })
  it.each(['[site](https://example.invalid/a)','[section](#heading)','[mail](mailto:a@example.invalid)','[p][r]\n\n[r]: https://example.invalid','Text [^n]\n\n[^n]: footnote','[site](//example.invalid)'])('does not warn about relative resource for %s',source=>{
    const r=exportPortableMarkdown(source)
    expect(r.text).toBe(source);expect(r.warnings).not.toContain('relativeResources')
  })
  it('preserves opaque regions, indentation and user annotations',()=>{
    const literals=[
      '---\nmessage: |\n  - `lmd:toggle` literal\n    - child\n---',
      '\t- `lmd:toggle` tab code\n\t  - child',
      '<pre>\n'+fold+'\n</pre>',
      '~~~md\n'+ol+'\n'+toc+'\n~~~',
      '- item\n\n    ```markdown\n    - `lmd:toggle` literal\n      - child\n    ```',
      'before <!-- ordinary HTML comment --> after'
    ].join('\n\n')
    const r=exportPortableMarkdown(literals,{render})
    expect(r.text).toBe(literals)
  })
  it('does not remove incomplete or user-authored marker regions',()=>{
    for(const source of [
      '<!-- localmd:toc:start -->\n\ntext\n\n<!-- localmd:toc:end -->',
      '<!-- localmd:toc:start -->\n\n- [link](#h)',
      '<!-- localmd:toc:end -->\n\n# H',
      '- `lmd:toggle` # title\n  - child', // removal would turn title into a heading
      '- `lmd:toggle` [x] task\n  - child' // removal would introduce a checkbox
    ])expect(exportPortableMarkdown(source,{render}).text).toBe(source)
  })
  it('only strips a generated index signature with verified ownership',()=>{
    const body='# Heading\n\n- [A](./A.md)\n'
    const h='<!-- localmd:directory-index-v1 11111111-1111-1111-1111-111111111111 '+createHash('sha256').update(body).digest('hex')+' -->\n'
    expect(exportPortableMarkdown(h+body,{render}).text).toBe(h+body)
    expect(exportPortableMarkdown(h+body,{render,verifiedGeneratedIndex:true}).text).toBe(body)
  })
  it('fast path, ordinary anchors, media, references and footnotes unchanged',()=>{
    const source='# H {my-id}\n\n[link](#my-id) [ref][r] [^1]\n\n![image](localmd-asset:'+'a'.repeat(64)+') ![relative](./a.png)\n\n[r]: ./x.md\n[^1]: foot'
    const fn=vi.fn(render);const r=exportPortableMarkdown(source,{render:fn,fragment:true})
    expect(fn).not.toHaveBeenCalled();expect(r.text).toBe(source)
    expect(r.warnings).toEqual(expect.arrayContaining(['headingAnchors','localAsset','relativeResources','fragmentDependencies']))
    expect(portableWarningText(r.warnings).length).toBeGreaterThan(0)
    expect(exportPortableMarkdown('plain'.repeat(500000),{render:fn}).text.length).toBe(2500000)
    expect(fn).not.toHaveBeenCalled()
  })
  it('bounded malformed parser, large special source, unavailable host preserve every byte',()=>{
    const large=fold+'\n\n'+'x'.repeat(129*1024)
    const fn=vi.fn(render)
    for(const [source,r] of [[large,fn],[fold,()=>'{'],[fold,undefined]] as const){
      const out=exportPortableMarkdown(source,{render:r});expect(out.text).toBe(source);expect(out.warnings).toContain('unverifiedMarkers')
    }
    expect(fn).not.toHaveBeenCalled()
  })
})
