import {createHash} from 'node:crypto'

// Exact Lute 1.7.6 bytes AFTER the existing S6 autolink patch. These
// replacements fail closed if upstream changes and never edit node_modules.
export const LUTE_RICH_BASE_SHA256='fa2abcb93d789be96c445e2d3b7ecc4017b259ba66b0e51777fccaad87f40c04'
export function patchLuteRichFidelity(source){
  if(createHash('sha256').update(source,'utf8').digest('hex')!==LUTE_RICH_BASE_SHA256)
    throw Error('Pinned Lute rich fidelity input changed')
  let result=source
  const replace=(before,after)=>{
    if(result.split(before).length!==2)throw Error('Lute rich fidelity anchor changed: '+before.slice(0,100))
    result=result.replace(before,after)
  }
  // WYS image alt is emitted as an attribute while DisableTags is active.
  // Escaped Markdown and HTML entities must produce characters, never editor
  // markup inside that attribute (which used to swallow quotes/src/title).
  replace('prototype.renderLinkText=function FJ(a,b){var a,b,c;c=this;if(b){c.BaseRenderer.Write(a.Tokens);}',
    'prototype.renderLinkText=function FJ(a,b){var a,b,c;c=this;if(b){c.BaseRenderer.Write(c.BaseRenderer.DisableTags>0?E.EscapeHTML(a.Tokens):a.Tokens);}')
  replace('prototype.renderBackslash=function DX(a,b){var a,b,c;c=this;if(b){',
    'prototype.renderBackslash=function DX(a,b){var a,b,c;c=this;if(c.BaseRenderer.DisableTags>0)return 2;if(b){')
  replace('prototype.renderHtmlEntity=function DV(a,b){var{a,b,c,d,e,f,g,$s,$r,$c}=$restore(this,{a,b});$s=$s||0;s:while(true){switch($s){case 0:c=this;if(!b){',
    'prototype.renderHtmlEntity=function DV(a,b){var{a,b,c,d,e,f,g,$s,$r,$c}=$restore(this,{a,b});$s=$s||0;s:while(true){switch($s){case 0:c=this;if(c.BaseRenderer.DisableTags>0){if(b)c.BaseRenderer.Write(E.EscapeHTML(a.Tokens));return 2;}if(!b){')
  // Code inside an alt label has no editor caret wrapper or closing tag.
  replace('prototype.renderCodeSpan=function FY(a,b){var{a,b,c,d,e,f,g,$s,$r,$c}=$restore(this,{a,b});$s=$s||0;s:while(true){switch($s){case 0:c=this;if(b){',
    'prototype.renderCodeSpan=function FY(a,b){var{a,b,c,d,e,f,g,$s,$r,$c}=$restore(this,{a,b});$s=$s||0;s:while(true){switch($s){case 0:c=this;if(c.BaseRenderer.DisableTags>0)return 2;if(b){')
  replace('prototype.renderCodeSpanContent=function GA(a,b){var a,b,c,d;c=this;if(b){',
    'prototype.renderCodeSpanContent=function GA(a,b){var a,b,c,d;c=this;if(c.BaseRenderer.DisableTags>0){if(b)c.BaseRenderer.Write(E.EscapeHTML(a.Tokens));return 2;}if(b){')
  replace('prototype.renderCodeSpanCloseMarker=function GB(a,b){var a,b,c,d,e;c=this;if(b){',
    'prototype.renderCodeSpanCloseMarker=function GB(a,b){var a,b,c,d,e;c=this;if(c.BaseRenderer.DisableTags>0)return 2;if(b){')
  // IR retains editable source markers AND a rendered img. Compose the
  // label from its actual text leaves (not just the first NodeLinkText).
  replace('n=a.ChildByType(40);if(!(EB.nil===n)&&0<n.Tokens.$length){o=A.ReplaceAll(n.Tokens,D.CaretTokens,CY.nil);m=$append(m,new CZ(["alt",($bytesToString(o))]));}c.BaseRenderer.Tag("img",m,true);',
    'var lmdAlt="",lmdStack=[a.FirstChild];while(lmdStack.length){var lmdNode=lmdStack.pop();if(lmdNode===EB.nil)continue;if(lmdNode.Next!==EB.nil)lmdStack.push(lmdNode.Next);if(lmdNode.FirstChild!==EB.nil)lmdStack.push(lmdNode.FirstChild);if([16,40,29,401,44,433,434,543,412].includes(lmdNode.Type))lmdAlt+=$bytesToString(A.ReplaceAll(lmdNode.Tokens,D.CaretTokens,CY.nil));}if(lmdAlt)m=$append(m,new CZ(["alt",$bytesToString(E.EscapeHTML(new CY($stringToBytes(lmdAlt))))]));var lmdTitle=i.ChildByType(42);if(lmdTitle!==EB.nil)m=$append(m,new CZ(["title",$bytesToString(E.EscapeHTML(A.ReplaceAll(lmdTitle.Tokens,D.CaretTokens,CY.nil)))]));c.BaseRenderer.Tag("img",m,true);')
  // WYS and IR rendered only NodeLinkDest from a reference definition, so an
  // unrelated rich edit silently erased NodeLinkTitle. Keep the actual AST
  // title in the editable definition text (not a cache of the opening file).
  // Quote/escape the Markdown content, *then* escape it as HTML text. Go
  // strings in the generated Lute bundle contain UTF-8 bytes; these ASCII
  // substitutions deliberately leave non-ASCII bytes untouched.
  for (const name of ['DD','LO']) {
    const prefix='prototype.renderLinkRefDef=function '+name+'(a,b){var a,b,c,d,e;c=this;if(b){d=a.FirstChild.ChildByType(41).Tokens;e=H.BytesToStr(d);c.BaseRenderer.WriteString("["+H.BytesToStr(a.Tokens)+"]:");if(!("\\xE2\\x80\\xB8"===e)){c.BaseRenderer.WriteString(" ");}'
    const old=prefix+'c.BaseRenderer.WriteString(e+"\\n");}return 1;};'
    // The live Vditor parse modes deliberately keep the authored Markdown
    // escapes in NodeLinkTitle.Tokens. Escaping those tokens again made each
    // Spin double literal backslashes and grow entity prefixes. Only the
    // ordinary parser exposes decoded text. For raw tokens, escape just a
    // bare double quote (e.g. a title originally delimited by apostrophes).
    const next=prefix+String.raw`c.BaseRenderer.Write(E.EscapeHTML(d));var title=a.FirstChild.ChildByType(42);if(title!==EB.nil){var esc=H.BytesToStr(title.Tokens);if(c.BaseRenderer.Options.VditorWYSIWYG||c.BaseRenderer.Options.VditorIR){var lmdBackslashes=0,lmdTitle="";for(var k=0;k<esc.length;k++){var ch=esc[k];if(ch==='"'&&!(lmdBackslashes%2))lmdTitle+="\\";lmdTitle+=ch;lmdBackslashes=ch==="\\"?lmdBackslashes+1:0;}esc=lmdTitle;}else{esc=esc.replace(/&(?=(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);)/gi,"&amp;").replace(/\\/g,"\\\\").replace(/"/g,'\\"');}c.BaseRenderer.WriteString(' "');c.BaseRenderer.Write(E.EscapeHTML(new CY($stringToBytes(esc))));c.BaseRenderer.WriteString('"');}c.BaseRenderer.WriteString("\n");}return 1;};`
    replace(old,next)
  }
  // Only a true Markdown HardBreak gets this provenance marker. Ordinary
  // soft newlines and native caret placeholder BRs do not.
  for(const name of ['GY','PH']){
    const before='prototype.renderHardBreak=function '+name+'(a,b){var a,b,c;c=this;if(b){c.BaseRenderer.Tag("br",DH.nil,true);}return 2;};'
    const after='prototype.renderHardBreak=function '+name+'(a,b){var a,b,c;c=this;if(b){c.BaseRenderer.Tag("br",new DH([new CZ(["data-lmd-hard-break","1"])]),true);}return 2;};'
    replace(before,after)
  }
  return result
}
