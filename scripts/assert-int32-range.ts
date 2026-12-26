import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildServerGraphRegistriesIRDocuments } from 'genshin-ts/runtime/core'

import { irToGia } from '../src/compiler/ir_to_gia_transform/index.js'
import { compileTsToGs, createTsToGsProgramCache } from '../src/compiler/ts_to_gs_pipeline.js'
import { initCliI18n } from '../src/i18n/index.js'
import { DEFAULT_GIA_PROTO } from '../src/injector/proto.js'
import type { IRDocument } from '../src/runtime/IR.js'
import { configId, guid, int, listLiteral } from '../src/runtime/value.js'
import { parseVariableDefinitions } from '../src/runtime/variables.js'

initCliI18n('en-US')

const root = process.cwd()
const dir = path.join(root, '.tmp/int32-range')
fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(dir, { recursive: true })
const cache = createTsToGsProgramCache()

async function compileAndRun(name: string, source: string) {
  const file = path.join(dir, `${name}.ts`)
  fs.writeFileSync(file, source, 'utf8')
  const result = await compileTsToGs({
    cfgDir: root,
    cfg: { compileRoot: '.', entries: [file], outDir: path.join(dir, 'out') },
    programCache: cache
  })
  await import(`${pathToFileURL(result.entryOutFiles[0]).href}?t=${Date.now()}-${Math.random()}`)
  return buildServerGraphRegistriesIRDocuments()
}

// 1. Runtime constructors & boundaries
assert.equal(new int(2147483647n).value, 2147483647n)
assert.equal(new int(-2147483648n).value, -2147483648n)
assert.throws(() => new int(2147483648n), /2147483648.*\[-2147483648, 2147483647\]/)
assert.throws(() => new int(-2147483649n), /-2147483649.*\[-2147483648, 2147483647\]/)
assert.throws(() => new int(99999999999999n), /99999999999999.*\[-2147483648, 2147483647\]/)
assert.throws(() => new guid(2147483648n), /guid value 2147483648/)
assert.throws(() => new configId(-2147483649n), /config_id value -2147483649/)
assert.throws(() => new listLiteral('int', [1n, 99999999999999n]), /99999999999999/)

// 2. Graph variables & lists
assert.throws(() => parseVariableDefinitions({ x: 99999999999999n }), /99999999999999/)
assert.throws(() => parseVariableDefinitions({ xs: [2147483648n] }), /2147483648/)

// 3. Direct IR -> GIA validation (prevents silent protobuf int32 truncation)
const overflowArgIr: IRDocument = {
  ir_version: 1,
  ir_type: 'node_graph',
  graph: { type: 'server', id: 1073741825, name: 'overflow_arg' },
  nodes: [
    { id: 1, type: 'when_entity_is_created', next: [{ node_id: 2 }] },
    {
      id: 2,
      type: 'print_string',
      args: [{ type: 'conn', value: { node_id: 3, index: 0, type: 'str' } }]
    },
    { id: 3, type: 'data_type_conversion', args: [{ type: 'int', value: 99999999999999 }] }
  ]
}
assert.throws(
  () => irToGia(overflowArgIr, { protoPath: DEFAULT_GIA_PROTO }),
  /99999999999999.*\[-2147483648, 2147483647\]/
)

const overflowVarIr: IRDocument = {
  ir_version: 1,
  ir_type: 'node_graph',
  graph: { type: 'server', id: 1073741825, name: 'overflow_var' },
  variables: [{ name: 'bad', type: 'int', value: 2147483648 }],
  nodes: []
}
assert.throws(
  () => irToGia(overflowVarIr, { protoPath: DEFAULT_GIA_PROTO }),
  /2147483648.*\[-2147483648, 2147483647\]/
)

// 4. End-to-end issue #23 reproduction
await assert.rejects(
  () =>
    compileAndRun(
      'issue_23_overflow',
      `import { g } from 'genshin-ts/runtime/core'
g.server({ id: 1073741825 }).on('whenEntityIsCreated', (_evt, f) => {
  const cond = f.queryTimestampUtc0() > 99999999999999n
  if (cond) {
    f.printString('cond=true')
  } else {
    f.printString('cond=false')
  }
})
`
    ),
  /99999999999999.*\[-2147483648, 2147483647\]/
)

// 5. End-to-end valid int32 boundary values
const validDocs = await compileAndRun(
  'int32_boundaries_ok',
  `import { g } from 'genshin-ts/runtime/core'
g.server({ id: 1073741826 }).on('whenEntityIsCreated', (_evt, f) => {
  const a = f.queryTimestampUtc0() > 2147483647n
  const b = f.queryTimestampUtc0() < -2147483648n
  if (a || b) {
    f.printString('edge')
  }
})
`
)
const validDoc = validDocs.find((d) => d.graph.id === 1073741826)
assert.ok(validDoc)
assert.ok(irToGia(validDoc, { protoPath: DEFAULT_GIA_PROTO }).length > 0)

fs.rmSync(dir, { recursive: true, force: true })
console.log('[ok] int32 range checks reject out-of-range integers and allow int32 bounds')
