// Lossless contact sheet from actual screenshots. Label strips sit outside images.
import sharp from 'sharp';import path from 'node:path';import fs from 'node:fs';import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../docs/controls-audit/',import.meta.url)),cell='390x844-z150'
const pairs=[
 ['首屏／文档路径','before/'+cell+'/workspace.png','after/'+cell+'/workspace.png'],
 ['保存中／历史与更多','iterations/narrow-saving-before-grid.png','after/'+cell+'/saving.png'],
 ['完整工具栏＋大纲','iterations/outline-over-toolbar-before.png','extra-after/'+cell+'/outline.png']
]
const W=390,H=365,G=12,pads=38,items=[]
for(let i=0;i<pairs.length;i++){const [caption,a,b]=pairs[i];for(let j=0;j<2;j++){const x=j*(W+G),y=i*(H+pads+G);const img=await sharp(path.join(root,j?b:a)).extract({left:0,top:0,width:W,height:H}).png().toBuffer();items.push({input:img,left:x,top:y+pads});const l=Buffer.from('<svg width="390" height="38" xmlns="http://www.w3.org/2000/svg"><text x="12" y="26" font-family="Microsoft YaHei, sans-serif" font-size="17" fill="#252822">'+caption+' · '+(j?'修复后':'修复前')+'</text></svg>');items.push({input:l,left:x,top:y})}}
await sharp({create:{width:W*2+G,height:(H+pads+G)*3-G,channels:3,background:'#f5f4f0'}}).composite(items).png().toFile(path.join(root,'before-after.png'))
