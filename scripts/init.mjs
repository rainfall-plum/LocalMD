import {existsSync,readFileSync,writeFileSync,mkdirSync,copyFileSync,constants} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseDocument} from 'yaml'

const root=fileURLToPath(new URL('../',import.meta.url))
const actual=path.join(root,'localmd.yaml')
const example=path.join(root,'localmd.example.yaml')
const docs=path.join(root,'notes')
const welcome=path.join(docs,'欢迎使用.md')

function createOnly(action){
  try {action();return true}
  catch(error){if(error.code==='EEXIST')return false;throw error}
}

try {
  if(!existsSync(actual)){
    const config=parseDocument(readFileSync(example,'utf8'))
    if(config.errors.length||!config.contents?.items?.length)throw Error('示例配置不是有效的 YAML')
    config.commentBefore=null
    config.contents.items[0].key.commentBefore=' 修改 roots 下的路径并重启服务生效。'
    mkdirSync(docs,{recursive:true})
    if(!existsSync(welcome)){
      createOnly(()=>copyFileSync(path.join(root,'scripts','welcome.md'),welcome,constants.COPYFILE_EXCL))
    }
    config.set('roots',[{id:'notes',path:docs,access:'edit'}])
    config.setIn(['storage','imageDir'],path.join(root,'.localmd','images'))
    if(createOnly(()=>writeFileSync(actual,config.toString(),{flag:'wx'}))) {
      console.log('已创建默认配置 localmd.yaml。')
    }
  }
} catch(error) {
  console.error('无法生成默认配置：',error.message)
  process.exitCode=1
}
