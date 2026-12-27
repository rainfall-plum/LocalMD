# Lute 1.7.6

Bundled by Vditor 4.0.1. Lute is copyright (c) 2019-present, b3log.org,
licensed under the Mulan Permissive Software License v2 (Mulan PSL v2).
The exact upstream license is here as LICENSE, blob
18f1ffd2e3df515b87c2f63c0434e9cb1f454d3e:
https://github.com/88250/lute/blob/v1.7.6/LICENSE

LocalMD applies a version- and hash-guarded build-time optimization of
the already vendored GFM autolink fallback. It only memoizes a negative
colon search in a contiguous, unchanged token; no parsing rule changes.
The npm copy is left intact. The original vendor and affected function
fingerprints, and the review-on-upgrade rule, are in
editor/lute-autolink-patch.mjs.