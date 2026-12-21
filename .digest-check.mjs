/**
 * Regression checks for the boot-block changes:
 *   - digest counters are per session (no cross-session bleeding)
 *   - a reminder survives budget truncation and the block stays <= BOOT_TOTAL
 *   - the memory map never silently drops clusters' tail pages
 * Run with: node .digest-check.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'

const root = await mkdtemp(join(tmpdir(), 'dmp-digest-'))

const bigSoul = ['# Soul', '', ...Array.from({ length: 60 }, (_, i) => `- soul line ${i}: ${'x'.repeat(70)}`), ''].join('\n')
const bigMemory = ['# Memory', '', ...Array.from({ length: 120 }, (_, i) => `- memory line ${i}: ${'y'.repeat(70)}`), ''].join('\n')
await writeFile(join(root, 'SOUL.md'), bigSoul, 'utf8')
await writeFile(join(root, 'MEMORY.md'), bigMemory, 'utf8')
await writeFile(join(root, 'log.md'), '# log\n\n## [2026-12-21] note | recent\n\nfresh write\n', 'utf8')
await mkdir(join(root, 'identity'), { recursive: true })
await mkdir(join(root, 'user'), { recursive: true })
for (let i = 0; i < 12; i += 1) {
  const title = `身份页${String(i + 1).padStart(2, '0')}`
  await writeFile(join(root, 'identity', `p${i}.md`), `---\ntitle: ${title}\ntype: identity\nsalience: 1\nsummary: 摘要${i}\n---\n\n# ${title}\n`, 'utf8')
}
for (let i = 0; i < 40; i += 1) {
  const title = `很长很长的项目标题用来撑爆预算${String(i).padStart(2, '0')}号页面`
  await mkdir(join(root, 'projects'), { recursive: true })
  await writeFile(join(root, 'projects', `long${i}.md`), `---\ntitle: ${title}\ntype: project\nsalience: 1\nsummary: 很长的摘要${'z'.repeat(40)}\n---\n\n# ${title}\n`, 'utf8')
}

let boot = null
const ctx = {
  logger: { info() {} },
  effect(fn) { const dispose = fn(); return dispose },
  inject(_deps, fn) {
    fn({
      ...ctx,
      webServer: { register() { return () => {} } },
      systemPrompt: { context(options) { boot = options; return () => {} } },
    })
  },
}
apply(ctx, { memoryDir: root })
assert.ok(boot && typeof boot.text === 'function', 'boot context registered')

const session = (id) => ({ session: { id, header: { id } } })
const soft = /### 记忆待沉淀/

// 1) First call in a fresh session starts at zero turns. 15 renders = 14 turns, no reminder.
for (let i = 0; i < 15; i += 1) {
  const text = boot.text(session('A'))
  assert.ok(!soft.test(text), `no reminder yet on A render ${i + 1}`)
}
// 16th render = 15 turns -> reminder for A only.
const a16 = boot.text(session('A'))
assert.match(a16, soft, 'A gets its reminder after 15 counted turns')

// A different session that never rendered before must not inherit A's counter.
const b1 = boot.text(session('B'))
assert.ok(!soft.test(b1), 'B starts at zero and is not pushed over by A')
assert.match(boot.text(session('A')), soft, 'A is still in reminder state')

// A session disposed/replaced by a new id also starts clean.
const c1 = boot.text({ session: { header: { id: 'C' } } })
assert.ok(!soft.test(c1), 'session id is read from header.id as well')

// 2) Map truncation marker: the 12-page cluster must say how many were hidden.
assert.match(a16, /等 \d+ 个/, 'clustered map announces pages beyond the first 9')
assert.ok(a16.length <= 7200, `boot block stays within budget (got ${a16.length})`)

// 3) Time-based reminder on stale log.md: it must survive body truncation.
const old = new Date(Date.now() - 5 * 60 * 60 * 1000)
await utimes(join(root, 'log.md'), old, old)
const stale = boot.text(session('D'))
assert.match(stale, soft, 'stale store triggers a reminder')
assert.match(stale, /已截断/, 'the long body is actually truncated in this fixture')
assert.ok(stale.indexOf('### 记忆待沉淀') > stale.indexOf('已截断'), 'reminder sits after the truncated body, untouched')
assert.ok(stale.length <= 7200, `truncated block stays within budget (got ${stale.length})`)
assert.ok(stale.endsWith('记「无新增」。'), 'reminder text is complete at the end')

// 4) Writing log.md resets that session's counter (fresh mtime).
await writeFile(join(root, 'log.md'), '# log\n\n## [2026-12-21] note | wrote now\n', 'utf8')
const afterWrite = boot.text(session('A'))
assert.ok(!soft.test(afterWrite), 'a store write resets the session counter')

console.log('digest-check: per-session counters, budget-safe reminder, map overflow all ok')
await rm(root, { recursive: true, force: true })
