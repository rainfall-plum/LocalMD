import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseDocument} from 'yaml'

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const notes = path.join(root, 'notes')
const actual = path.join(root, 'localmd.yaml')
const source = path.join(root, 'templates', 'zh-CN')

// Never follow a linked notes or template directory into a user's other files.
function ordinaryDirectory(dir, create = false) {
  if (create) {
    try { mkdirSync(dir) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const st = lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink() || path.relative(dir, realpathSync(dir)) !== '') {
    throw Error('不是普通目录：' + dir)
  }
}

function installTemplates() {
  ordinaryDirectory(path.dirname(source))
  ordinaryDirectory(source)
  const files = readdirSync(source, {withFileTypes: true}).filter(f => /^\d{2}-.+\.md$/.test(f.name))
  if (!files.length || files.some(f => !f.isFile())) throw Error('模板包缺失或包含非普通文件。')
  ordinaryDirectory(notes, true)
  const dest = path.join(notes, '文档模板')
  ordinaryDirectory(dest, true)
  let created = 0
  for (const {name} of files) {
    const target = path.join(dest, name)
    // A name collision, including a link, is never an instruction to update it.
    if (lstatSync(target, {throwIfNoEntry: false})) continue
    try { copyFileSync(path.join(source, name), target, constants.COPYFILE_EXCL); created++ }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  console.log('文档模板：新增 ' + created + ' 份；已有同名文件保留。')
}

try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--templates') {
    installTemplates()
  } else if (args.length) {
    throw Error('用法：node scripts/init.mjs [--templates]')
  } else if (!existsSync(actual)) {
    const config = parseDocument(readFileSync(path.join(root, 'localmd.example.yaml'), 'utf8'))
    if (config.errors.length || !config.contents?.items?.length) throw Error('示例配置不是有效的 YAML')
    config.commentBefore = null
    config.contents.items[0].key.commentBefore = ' 修改 roots 下的路径并重启服务生效。'
    config.set('roots', [{id: 'notes', path: notes, access: 'edit'}])
    config.setIn(['storage', 'imageDir'], path.join(root, '.localmd', 'images'))
    installTemplates()
    try {
      writeFileSync(actual, config.toString(), {flag: 'wx'})
      console.log('已创建默认配置 localmd.yaml。')
    } catch (error) { if (error.code !== 'EEXIST') throw error }
  }
} catch (error) {
  console.error('无法初始化 LocalMD：', error.message)
  process.exitCode = 1
}
