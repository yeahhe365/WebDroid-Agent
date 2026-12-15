import { parseArgs } from 'node:util'
import { runnerImport } from 'vite'

const { values } = parseArgs({ options: {
  holdout: { type: 'boolean' }, json: { type: 'boolean' }, id: { type: 'string' },
} })
const split = values.holdout ? 'holdout' : 'tune'
// Load just one split. The regular test suite also imports only the tuning set.
const load = async (file) => (await runnerImport(`./test/eval/${file}.ts`, { configFile: false })).module
const { scenarios } = await load(split)
const { evaluate, summarize } = await load('evaluate')
const ids = new Set(scenarios.map((scenario) => scenario.id))
if (!ids.size || ids.size !== scenarios.length) throw new Error(`Empty or duplicate ${split} scenarios`)
if (values.id !== undefined && !ids.has(values.id)) throw new Error(`Unknown ${split} task ${values.id}`)
const rows = []
for (const scenario of scenarios) {
  rows.push(await evaluate(scenario, values.id === undefined || values.id === scenario.id))
}
const summary = summarize(rows)
if (values.json) {
  console.log(JSON.stringify({ version: 1, split, summary, rows }, null, 2))
} else {
  console.log(`WebDroid offline evaluation • ${split}`)
  console.table(rows.filter((row) => row.outcome !== 'not_run').map(({ id, probe, outcome, engine, reviewReason, correct, actions, repeats, misses, calls, images, elapsedMs }) =>
    ({ id, probe: probe ?? '', outcome, engine: engine ?? '', review: reviewReason ?? '', correct, actions, repeats, misses, calls, images, elapsedMs })))
  console.log(summary)
  for (const row of rows) {
    if (summary.regressions.includes(row.id) || row.outcome === 'unavailable') console.error(row.id, row.detail)
  }
}
if (!summary.ok) process.exitCode = 1
