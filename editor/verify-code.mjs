import assert from 'node:assert/strict'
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
export async function verifyCodeRules(page,frame,state){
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

  // Verify the compact real selector, manual tags and native shortcut on a touch-sized iframe.
  await page.locator('iframe').evaluate(el=>{el.style.width='390px'})
  await state('wysiwyg','# 语言设置\n\n'+fence+'c\n'+cases[0][1]+'\n'+fence+'\n')
  const code=frame.locator('.vditor-wysiwyg__preview code').first()
  await code.click()
  const rule=frame.getByRole('combobox',{name:'代码语言'}),panel=frame.locator('[data-lmd-title="代码块设置"]')
  await rule.waitFor()
  const bounds=await panel.evaluate(el=>{const q=el.querySelector('select'),r=q.getBoundingClientRect(),p=el.getBoundingClientRect();return [r.width,r.height,r.left,p.left,p.right,innerWidth]})
  assert.ok(bounds[0]>=120 && bounds[1]>=24 && bounds[2]>=0 && bounds[3]>=-1 && bounds[4]<=bounds[5]+1,'390px dropdown bound: '+bounds)
  await page.keyboard.press('Alt+Enter')
  assert.ok(await rule.evaluate(e=>document.activeElement===e),'Alt+Enter from code focuses the picker')
  await rule.press('Alt+Enter')
  assert.ok(await frame.locator('.vditor-wysiwyg .vditor-reset').first().evaluate(e=>document.activeElement===e),'Alt+Enter returns to code')
  await rule.selectOption('@custom')
  const manual=frame.getByRole('textbox',{name:'手动输入代码语言'})
  await manual.fill('brand-test')
  await page.keyboard.press('Escape')
  await state('sv',undefined)
  assert.match(await frame.locator('textarea.vditor-sv').inputValue(),/\x60{3}brand-test\n/)
  assert.equal(await frame.locator('.vditor-preview code span[class^="hljs-"]').count(),0)
  await state('wysiwyg',undefined)
  await frame.locator('.vditor-wysiwyg__preview code').first().click()
  assert.equal(await rule.inputValue(),'brand-test')
  await rule.selectOption('')
  await state('sv',undefined)
  assert.match(await frame.locator('textarea.vditor-sv').inputValue(),/\x60{3}\nint main/)
  console.log('28 tags + 3 fallbacks × three modes, two palettes and 390px picker/keyboard passed.')
}
