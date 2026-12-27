import {spawnSync} from 'node:child_process'
import {mkdtempSync,existsSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// All product-history entrances run fail-fast on unfiltered real browser cases.
// The last two independently prove source-to-DOM mapping; they do not replace
// the production history acceptance in the first ten entries.
export const historyReleaseEntries = [
  ['s5-cross-mode-history.browser.mjs', '.'],
  ['s5-history-boundaries.browser.mjs'],
  ['s5-host-history-domain.browser.mjs'],
  ['s5-host-verified-checks.browser.mjs'],
  ['s5-empty-document-history.browser.mjs'],
  ['s5-paragraph-history.browser.mjs'],
  ['s5-list-history-batches.browser.mjs'],
  ['s5-history-budget.browser.mjs'],
  ['s5-block-selection.browser.mjs'],
  ['s5-structured-history.browser.mjs'],
  ['history-selection-structured.browser.mjs'],
  ['history-selection-fence.browser.mjs'],
]

export function historyReleaseEnvironment(base, evidence) {
  const env={...base,QA_EVIDENCE:evidence,QA_INCLUDE_OUTDENT:'1',QA_POINTER:'1',QA_STRICT_NATIVE_CARET:'1'}
  for(const key of ['QA_MODES','QA_CASES','QA_FIXTURE_ONLY','QA_PARAGRAPH_DIRECT','STRUCTURED_CASES','STRUCTURED_STARTS','STRUCTURED_DESTS','STRUCTURED_TIER']) delete env[key]
  return env
}

function run() {
  const directory=mkdtempSync(join(tmpdir(),'localmd-s5-release-'))
  const entries=[]
  console.log(`S5 real history evidence: ${directory}`)
  for(const [file,...args] of historyReleaseEntries){
    const evidence=join(directory,file.replace(/\.mjs$/,'.json'))
    entries.push(evidence)
    const result=spawnSync(process.execPath,[join('tests',file),...args],{stdio:'inherit',env:historyReleaseEnvironment(process.env,evidence)})
    if(result.status!==0||result.error){
      console.error(`S5 failed: ${file}; evidence retained at ${directory}`,result.error??result.signal??'')
      return result.status||1
    }
  }
  if(process.env.LOCALMD_KEEP_HISTORY_EVIDENCE==='1') console.log(`S5 evidence retained at ${directory}`)
  else {
    for(const file of entries) if(existsSync(file)) unlinkSync(file)
    rmdirSync(directory)
  }
  return 0
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) process.exitCode=run()
