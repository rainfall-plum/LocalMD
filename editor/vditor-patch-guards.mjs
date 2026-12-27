import {createHash} from 'node:crypto'
import {patchManifest} from './vditor-patch-manifest.mjs'

function sourceDigest(source) {
  return createHash('sha256').update(source.replace(/\r\n/g, '\n')).digest('hex')
}

// Count independent of native .replace semantics (non-global replacements still
// replace only the first hit). Do not run in the editor or inspect user text.
function occurrences(value, needle) {
  if (typeof needle === 'string') {
    if (!needle.length) throw Error('empty Vditor patch anchor')
    return value.split(needle).length - 1
  }
  const flags = needle.flags.includes('g') ? needle.flags : needle.flags + 'g'
  return [...value.matchAll(new RegExp(needle.source, flags))].length
}

export function createPatchAudit(manifest = patchManifest) {
  const seen = new Set()
  return {
    module(id, original) {
      let checks = 0
      const expect = (text, anchor, expected = 1) => {
        const actual = occurrences(text, anchor)
        if (actual !== expected) throw Error('Vditor patch ' + id + ': expected ' + expected + ', found ' + actual + ' for ' + String(anchor).slice(0,160))
        checks++
      }
      return {
        expect,
        edit(value) {
          return {value, replace(anchor, to, expected = 1) {
            expect(this.value, anchor, expected)
            this.value = this.value.replace(anchor, to)
            return this
          }}
        },
        finish() {
          if (seen.has(id)) throw Error('Duplicate Vditor patch module: ' + id)
          if (!Object.hasOwn(manifest, id)) throw Error('Unexpected Vditor patch module: ' + id)
          const [sha, operations] = manifest[id]
          if (sourceDigest(original) !== sha) throw Error('Vditor patch source changed: ' + id)
          if (checks !== operations) throw Error('Vditor patch operations changed: ' + id + ' expected ' + operations + ', got ' + checks)
          seen.add(id)
        },
      }
    },
    finish() {
      const missing = Object.keys(manifest).filter(id => !seen.has(id))
      if (missing.length) throw Error('Missing Vditor patch modules: ' + missing.join(', '))
    },
  }
}
