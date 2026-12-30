// Wire budgets count UTF-16 units of compact, escaped JSON (JS String.length),
// not source text, Unicode graphemes, response bytes, or model tokens.
export const AGENT_MIN_CHARS=512
export const AGENT_DEFAULT_CHARS=12000
export const AGENT_MAX_CHARS=32768
// UTF-8 uses at most three bytes per UTF-16 unit, including escaped JSON.
export const AGENT_MAX_RESPONSE_BYTES=AGENT_MAX_CHARS*3
