import { z } from 'zod';
import safeRegex from 'safe-regex2';

// Rules are set by the local config owner, compiled at startup, and run on a
// single directory-entry name (never a path or the contents of a document).
const literal = z.string().min(1).max(255).refine(value => value.trim() !== '' && !/[\\/]/u.test(value));
export const documentExclusion = z.union([
  literal,
  z.strictObject({
    match: z.enum(['exact', 'prefix', 'regex']),
    value: z.string().min(1).max(256),
    caseSensitive: z.boolean().optional(),
  }).refine(rule => rule.match === 'regex' || literal.safeParse(rule.value).success,
    { message: '精确和前缀规则仅接受文件名', path: ['value'] }),
]);
type Rule = z.infer<typeof documentExclusion>;

export function compileDocumentExclusions(rules: readonly Rule[] = []): (name: string) => boolean {
  const exact = new Set<string>(), folded = new Set<string>();
  const prefix: string[] = [], foldedPrefix: string[] = [], expressions: RegExp[] = [];
  rules.forEach((rule, index) => {
    const { match, value, caseSensitive } = typeof rule === 'string' ? { match: 'exact', value: rule, caseSensitive: false } : rule;
    if (match === 'regex') {
      let regex: RegExp;
      try { regex = new RegExp(value, caseSensitive ? 'u' : 'iu'); }
      catch { throw Error('LocalMD 配置有误：scan.excludeFiles.' + index + '.value：正则表达式无效'); }
      // This conservative startup check is a heuristic, not a runtime timeout.
      if (!safeRegex(regex)) throw Error('LocalMD 配置有误：scan.excludeFiles.' + index + '.value：正则表达式过于复杂或不受支持，请简化规则');
      expressions.push(regex);
    } else {
      const key = caseSensitive ? value : value.toLowerCase();
      if (match === 'exact') (caseSensitive ? exact : folded).add(key);
      else (caseSensitive ? prefix : foldedPrefix).push(key);
    }
  });
  if (!rules.length) return () => false;
  return name => {
    if (exact.has(name) || prefix.some(p => name.startsWith(p))) return true;
    if (folded.size || foldedPrefix.length) {
      const key = name.toLowerCase();
      if (folded.has(key) || foldedPrefix.some(p => key.startsWith(p))) return true;
    }
    return expressions.some(regex => regex.test(name));
  };
}
