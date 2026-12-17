import {existsSync,readFileSync,writeFileSync,mkdirSync,copyFileSync,constants} from 'node:fs'
import path from 'node:path'
import {parseDocument} from 'yaml'
if(!existsSync('localmd.yaml')){
  const config=parseDocument(readFileSync('localmd.example.yaml','utf8'))
  config.commentBefore=null
  config.contents.items[0].key.commentBefore=' 修改 roots 下的路径并重启服务生效。'
  const docs=path.resolve('notes')
  mkdirSync(docs,{recursive:true})
  if(!existsSync(path.join(docs,'欢迎使用.md')))copyFileSync('scripts/welcome.md',path.join(docs,'欢迎使用.md'),constants.COPYFILE_EXCL)
  config.set('roots',[{id:'notes',path:docs,access:'edit'}])
  config.setIn(['storage','imageDir'],path.resolve('.localmd/images'))
  writeFileSync('localmd.yaml',config.toString(),{flag:'wx'})
}
