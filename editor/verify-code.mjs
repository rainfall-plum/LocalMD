import assert from 'node:assert/strict'
import sharp from 'sharp'
const cases = [
  ['c','int main(void) { /* audit */ const char *s="ok"; return 42; }'],
  ['c++','// text\nnamespace demo { constexpr int n = 7; }'],
  ['c#','// text\npublic class Demo { public bool Ready = true; }'],
  ['java','public class Demo { private String text = "ok"; }'],['kotlin','fun test() = "ok"'],
  ['js','const x = "ok";'],['jsx','const app = <main>Hello</main>;'],['ts','interface V { ok: boolean }'],['tsx','const App = () => <div>Hello</div>;'],
  ['py','def greet():\n    return "ok"'],['go','package main\nfunc main() {}'],['rs','fn main() { let a = "ok"; }'],['swift','let name: String = "ok"'],
  ['bash','#!/bin/bash\necho "$HOME" # shell'],['zsh','echo "$HOME" # shell'],['pwsh','Get-ChildItem -Path "C:/tmp" # note'],
  ['sql','SELECT name FROM users WHERE active = 1;'],['html','<strong title="ok">Hello</strong>'],['css','.box { color: red; }'],
  ['json','{"key": true}'],['yml','name: example'],['toml','[demo]\nvalue = "ok"'],['dockerfile','FROM alpine\nRUN echo "ok"'],
  ['php','<?php echo "ok"; ?>'],['ruby','def hello\n  puts "ok"\nend'],['lua','local x = "ok"'],['dart','void main() { print("hi"); }'],
  ['diff','--- a/a\n+++ b/a\n-old\n+new'],
]
const plain = [['no-such-grammar','const ignored = true;'],['','int main(void) { return 42; }'],['text','const plain = true;']]
const fence=String.fromCharCode(96).repeat(3)
const fixture=[...cases,...plain].map(([lang,src])=>fence+lang+'\n'+src+'\n'+fence).join('\n\n')+'\n'
// Compare actual painted glyphs in Chrome screenshots, not just classes in hidden preview DOM.
async function verifyEditableColors(page,frame,state){
  const sample='// Bounds and colors.\nint lookup(int value) {\n    const char *name = "reader";\n    return value + 42;\n}'
  const md='# Colors\n\n'+fence+'cpp\n'+sample+'\n'+fence+'\n\nOutside.\n'
  for(const mode of ['wysiwyg','ir']){
    await state(mode,md)
    const group=frame.locator('.vditor-'+mode+' [data-type=code-block]').first()
    const preview=group.locator(mode==='ir'?'.vditor-ir__preview > code':'.vditor-wysiwyg__preview > code')
    const source=group.locator(mode==='ir'?'.vditor-ir__marker--pre > code':'.vditor-wysiwyg__pre > code')
    await preview.locator('[data-lmd-tone=keyword]').waitFor()
    await preview.click();await source.waitFor()
    await source.evaluate(()=>new Promise(requestAnimationFrame))
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>window.postAppearance({theme,toolbar:'full'}),theme)
      await frame.locator('html[data-theme="'+theme+'"]').waitFor({state:'attached'})
      const colors=await preview.evaluate(el=>{
        const values={}
        for(const item of el.querySelectorAll('[data-lmd-tone]'))values[item.dataset.lmdTone]=getComputedStyle(item).color.match(/\d+/g).slice(0,3).map(Number)
        return values
      })
      const map=await source.evaluate(code=>{
        const text={}
        for(const [k,ranges] of CSS.highlights){
          if(!k.startsWith('lmd-code-'))continue
          text[k.slice(9)]=[...ranges].map(r=>{
            const range=new Range();range.setStart(r.startContainer,r.startOffset);range.setEnd(r.endContainer,r.endOffset)
            if(!code.contains(r.startContainer)||!code.contains(r.endContainer))throw new Error('stale highlight')
            return range.toString()
          })
        }
        return text
      })
      const expected={comment:'// Bounds and colors.',type:'int',name:'lookup',string:'"reader"',keyword:'return',number:'42'}
      for(const [tone,token] of Object.entries(expected))assert.ok(map[tone]?.includes(token),mode+' '+theme+' range for '+tone)
      const png=await source.screenshot(),{data,info}=await sharp(png).raw().toBuffer({resolveWithObject:true})
      for(const tone of Object.keys(expected)){
        const rgb=colors[tone]
        assert.ok(rgb,mode+' '+theme+' preview '+tone)
        let matches=0
        for(let i=0;i<data.length;i+=info.channels)if(rgb.every((c,k)=>Math.abs(c-data[i+k])<=12))matches++
        assert.ok(matches>=1,mode+' '+theme+' live pixels match '+tone+': '+rgb)
      }
      assert.equal(await source.locator('span').count(),0,'no injected editable markup')
      assert.equal((await source.textContent()).trimEnd(),sample)
    }
    // The operating system's IME candidate menu is not automated; verify the
    // composition boundary events withdraw the decoration until composition ends.
    await source.dispatchEvent('compositionstart',{data:''})
    assert.equal(await source.evaluate(()=>[...CSS.highlights.keys()].some(k=>k.startsWith('lmd-code-'))),false)
    await source.dispatchEvent('compositionend',{data:''})
    await source.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.ok(await source.evaluate(()=>CSS.highlights.has('lmd-code-type')))
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
  }
}

export async function verifyCodeRules(page,frame,state){
  await verifyEditableColors(page,frame,state)
  for(const mode of ['wysiwyg','ir','sv']){
    await state(mode,fixture)
    const pane=mode==='sv'?'.vditor-preview':mode==='ir'?'.vditor-ir__preview':'.vditor-wysiwyg__preview'
    const blocks=frame.locator(pane+' pre > code, pre'+pane+' > code')
    await blocks.first().locator('.hljs-comment').waitFor({state:'attached'})
    for(const [i,[tag,src]] of cases.entries()){
      const code=blocks.nth(i)
      assert.equal((await code.textContent()).trimEnd(),src,mode+' '+tag+' source unchanged')
      assert.ok(await code.locator('span[class*="hljs-"]').count(), mode+' '+tag+' grammar tokens')
    }
    for(const [i,[tag,src]] of plain.entries()){
      const code=blocks.nth(cases.length+i)
      assert.equal((await code.textContent()).trimEnd(),src)
      assert.equal(await code.locator('span[class*="hljs-"]').count(),0,mode+' plain fallback '+tag)
    }
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>window.postAppearance({theme,toolbar:'full'}),theme)
      await frame.locator('html[data-theme="'+theme+'"]').waitFor({state:'attached'})
      const c=await blocks.first().evaluate(el=>{
        const bg=getComputedStyle(el).backgroundColor
        const colors=['.hljs-keyword','.hljs-type','.hljs-string','.hljs-comment','.hljs-number'].map(sel=>getComputedStyle(el.querySelector(sel)).color)
        const lum=hex=>hex.match(/\d+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0)
        const contrast=(x,y)=>(Math.max(lum(x),lum(y))+.05)/(Math.min(lum(x),lum(y))+.05)
        return {bg,colors,ratios:colors.map(fg=>contrast(fg,bg))}
      })

      const ratios=await blocks.evaluateAll(items=>{
        const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)
        const bad=[]
        for(const item of items){const bg=lum(getComputedStyle(item).backgroundColor);for(const t of item.querySelectorAll('span[class]')){
          const fg=lum(getComputedStyle(t).color);if((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)<4.5)bad.push([item.className,t.className])
        }}return bad
      })
      assert.deepEqual(ratios,[],mode+' '+theme+' all representative grammar tokens have adequate contrast')
      assert.ok(new Set(c.colors).size>=4,mode+' '+theme+' C categories differ')
      assert.ok(c.ratios.every(r=>r>=4.5),mode+' '+theme+' C contrast: '+JSON.stringify(c))
    }
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
    if(mode==='sv'){
      // Narrow invariant: backend preview reuse must re-tokenize identical bytes on tag changes.
      const result=await blocks.first().evaluate(el=>{
        const text=el.textContent
        el.classList.replace('language-c','language-python');window.localHighlight(el.parentElement)
        const python=el.dataset.localmdLanguage
        el.classList.replace('language-python','language-no-known-lang');window.localHighlight(el.parentElement)
        return {python,unpainted:!el.querySelector('span')&&!el.classList.contains('hljs'),preserved:text===el.textContent}
      })
      assert.deepEqual(result,{python:'python',unpainted:true,preserved:true})
    }
  }


  // The parser may retain two nodes; the editor must never paint two copies.
  for(const [tag,source] of [cases[0],cases[1],cases.find(([lang])=>lang==='py'),['','int value = 42;']]){
    const original='# 语言设置\n\n'+fence+tag+'\n'+source+'\n'+fence+'\n\n编辑之外的正文。\n'
    await state('wysiwyg',original)
    const block=frame.locator('.vditor-wysiwyg [data-type=code-block]').first()
    const preview=block.locator(':scope > .vditor-wysiwyg__preview'),edit=block.locator(':scope > .vditor-wysiwyg__pre')
    await preview.waitFor()
    assert.equal(await edit.isVisible(),false,tag+' view source hidden')
    await preview.click()
    await edit.waitFor()
    assert.equal(await preview.isVisible(),false,tag+' edit preview hidden')
    await page.keyboard.press('Escape')
    await preview.waitFor()
    assert.equal(await edit.isVisible(),false,tag+' source closed by Escape')
    await preview.click()
    await frame.getByText('编辑之外的正文。',{exact:true}).click()
    await preview.waitFor()
    assert.equal(await edit.isVisible(),false,tag+' source closed on leaving block')
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
  }

  const puml='# 图表\n\n'+fence+'plantuml\n@startuml\nAlice -> Bob\n@enduml\n'+fence+'\n'
  await state('wysiwyg',puml)
  const diagram=frame.locator('.vditor-wysiwyg .vditor-wysiwyg__preview img').first()
  await diagram.waitFor()
  const diagramPreview=diagram.locator('xpath=ancestor::*[contains(@class,"vditor-wysiwyg__preview")][1]')
  await diagramPreview.click({position:{x:8,y:8}})
  await frame.locator('.vditor-wysiwyg__pre').first().waitFor()
  assert.ok(await diagram.isVisible(),'PlantUML remains a live preview during source editing')

  // Check real geometry and input on a narrow iframe, not the native OS menu.
  const frameEl=page.locator('iframe')
  await frameEl.evaluate(el=>{el.style.width='390px';el.style.height='460px'})
  await state('wysiwyg','# 语言设置\n\n'+fence+'c\n'+cases[0][1]+'\n'+fence+'\n\n其他正文。\n')
  const code=frame.locator('.vditor-wysiwyg__preview code').first()
  await code.click()
  const rule=frame.getByRole('button',{name:'代码语言',exact:true}),panel=frame.locator('[data-lmd-title="代码块设置"]')
  await rule.waitFor()
  const bounds=await panel.evaluate(el=>{
    const q=el.querySelector('.lmd-code-rule'),w=q.parentElement,r=q.getBoundingClientRect(),p=el.getBoundingClientRect(),l=w.getBoundingClientRect()
    return {button:r.width,height:r.height,left:p.left,right:p.right,width:innerWidth,aligned:Math.abs(r.top+r.height/2-l.top-l.height/2)<1}
  })
  assert.ok(bounds.button<=156 && bounds.height>=24 && bounds.left>=-1 && bounds.right<=bounds.width+1 && bounds.aligned,JSON.stringify(bounds))
  await page.keyboard.press('Alt+Enter')
  assert.ok(await rule.evaluate(e=>document.activeElement===e),'Alt+Enter from code focuses the picker')
  await rule.press('Alt+Enter')
  assert.ok(await frame.locator('.vditor-wysiwyg .vditor-reset').first().evaluate(e=>document.activeElement===e),'Alt+Enter returns to code')
  await rule.press('ArrowDown')
  const search=frame.getByRole('combobox',{name:'搜索代码语言'}),list=frame.getByRole('listbox',{name:'语言列表'})
  await search.waitFor()
  assert.ok(await search.evaluate(e=>document.activeElement===e))
  assert.ok(await list.getByRole('option').count()>180)
  const dimensions=await list.evaluate(el=>{
    const b=el.parentElement.getBoundingClientRect()
    return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,width:innerWidth,height:innerHeight,list:el.clientHeight,scroll:el.scrollHeight}
  })
  assert.ok(dimensions.top>=-1 && dimensions.left>=-1 && dimensions.right<=dimensions.width+1 && dimensions.bottom<=dimensions.height+1 &&
    dimensions.list<=280 && dimensions.scroll>dimensions.list,'scrollable compact catalog, '+JSON.stringify(dimensions))
  await search.fill('C++')
  await list.getByRole('option',{name:'C++',exact:true}).waitFor()
  await search.press('Enter')
  assert.equal((await rule.textContent()).trim(),'C++')
  assert.equal(await search.isVisible(),false)
  await rule.click()
  await search.fill('not-a-supported-rule')
  assert.ok(await frame.getByText('没有匹配的语言').isVisible())
  await search.press('Escape')
  assert.ok(await rule.evaluate(e=>document.activeElement===e),'Escape returns focus')
  await rule.click();await frame.getByText('其他正文。',{exact:true}).click({position:{x:4,y:8}})
  assert.equal(await search.isVisible(),false,'outside click clears the search menu')
  await code.click();await rule.click()
  await frame.getByRole('button',{name:'手动输入标签…'}).click()
  const manual=frame.getByRole('textbox',{name:'手动输入代码语言'})
  await manual.fill('discarded-tag')
  await page.keyboard.press('Escape')
  assert.equal((await rule.textContent()).trim(),'C++','Escape cancels a manual tag draft')
  await rule.click()
  await frame.getByRole('button',{name:'手动输入标签…'}).click()
  await manual.fill('brand-test')
  await manual.press('Enter')
  await state('sv',undefined)
  assert.match(await frame.locator('textarea.vditor-sv').inputValue(),/\x60{3}brand-test\n/)
  assert.equal(await frame.locator('.vditor-preview code span[class^="hljs-"]').count(),0)
  await state('wysiwyg',undefined)
  await frame.locator('.vditor-wysiwyg__preview code').first().click()
  assert.equal((await rule.textContent()).trim(),'brand-test')
  await rule.click()
  await list.getByRole('option',{name:'纯文本',exact:true}).click()
  await state('sv',undefined)
  assert.match(await frame.locator('textarea.vditor-sv').inputValue(),/\x60{3}\nint main/)
  console.log('28 tags and 3 fallbacks; no duplicate in 4 WYSIWYG cases; PlantUML, 390px bounded catalog, mouse/keyboard/unknown-tag passed.')
}
