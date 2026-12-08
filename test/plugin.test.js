import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { projectKey, patchHeaderCwd, isInsidePath } from '../src/index.js'

const header = (cwd) => ({
  type: 'session', version: 4, id: 'session-test-1', createdAt: 1,
  cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'standard',
})
const userMessage = { type: 'user/message', seq: 1, time: 2, data: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' }, role: 'user', id: 'm1' } }

function writeLog(dir, records, { splitHeader = true } = {}) {
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const frame = (lines) => zlib.zstdCompressSync(Buffer.from(lines.map((r) => JSON.stringify(r)).join('\n') + '\n'))
  const body = splitHeader
    ? Buffer.concat([frame(records.slice(0, 1)), frame(records.slice(1))])
    : frame(records)
  fs.writeFileSync(file, body)
  return file
}

function readRecords(file) {
  const frames = []
  const buffer = fs.readFileSync(file)
  let offset = 0
  while (offset < buffer.length) {
    const magic = buffer.readUInt32LE(offset)
    assert.equal(magic, 0xfd2fb528, 'zstd frame magic')
    let cursor = offset + 4
    const descriptor = buffer[cursor]
    cursor += 1
    cursor += (descriptor >> 5) & 1 ? 0 : 1
    cursor += [0, 1, 2, 4][descriptor & 3]
    const fcs = descriptor >> 6
    cursor += fcs === 0 ? (((descriptor >> 5) & 1) ? 1 : 0) : [0, 2, 4, 8][fcs]
    for (;;) {
      const block = buffer[cursor] | (buffer[cursor + 1] << 8) | (buffer[cursor + 2] << 16)
      cursor += 3
      const last = block & 1
      const type = (block >> 1) & 3
      cursor += type === 1 ? 1 : block >> 3
      if (last) break
    }
    if ((descriptor >> 2) & 1) cursor += 4
    frames.push(buffer.subarray(offset, cursor))
    offset = cursor
  }
  return frames.flatMap((part) => zlib.zstdDecompressSync(part).toString('utf8').split('\n').filter(Boolean))
}

test('projectKey follows the persistence backend readable keys', () => {
  assert.equal(projectKey('/home/ubuntu/Documents/tools/dsh'), '--home-ubuntu-Documents-tools-dsh--')
  assert.equal(projectKey('/tmp/dsh-demo'), '--tmp-dsh-demo--')
  assert.equal(projectKey('/a b/c d'), '--a~0020b-c~0020d--')
  assert.equal(projectKey('/tmp/emoji🎯x'), '--tmp-emoji~D83C~DFAFx--')
  assert.equal(projectKey('/x/y~z'), '--x-y~007Ez--')
  assert.equal(projectKey('/'), '--root--')
  assert.equal(projectKey('/C:/x/y'), '--C-x-y--')
})

test('projectKey is lossy by design: colliding paths share a project directory', () => {
  assert.equal(projectKey('/a-b/c'), projectKey('/a/b-c'))
})

test('patchHeaderCwd rewrites only the header frame and keeps every record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-move-session-'))
  try {
    const file = writeLog(dir, [header('/tmp/old'), userMessage])
    const before = fs.readFileSync(file)
    const result = patchHeaderCwd(file, '/tmp/old', '/tmp/new')

    assert.equal(result.records, 2)
    const records = readRecords(file).map((line) => JSON.parse(line))
    assert.equal(records[0].cwd, '/tmp/new')
    assert.deepEqual(records[1], userMessage)

    const after = fs.readFileSync(file)
    assert.ok(after.length > 0 && !after.equals(before), 'the log was rewritten')
    assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')).length, 0, 'no temporary file is left behind')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('patchHeaderCwd refuses a log whose header moved under it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-move-session-'))
  try {
    const file = writeLog(dir, [header('/tmp/old'), userMessage])
    assert.throws(() => patchHeaderCwd(file, '/tmp/other', '/tmp/new'), /header cwd changed/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('patchHeaderCwd refuses a first frame that is not the header alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-move-session-'))
  try {
    const file = writeLog(dir, [header('/tmp/old'), userMessage], { splitHeader: false })
    assert.throws(() => patchHeaderCwd(file, '/tmp/old', '/tmp/new'), /first frame is not a single header record/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('isInsidePath keeps sibling prefixes apart', () => {
  assert.equal(isInsidePath('/a/b', '/a/b/c'), true)
  assert.equal(isInsidePath('/a/b', '/a/b'), true)
  assert.equal(isInsidePath('/a/b', '/a/bc'), false)
  assert.equal(isInsidePath('/a/b', '/a'), false)
  assert.equal(isInsidePath('/a/b', '/a/b/..'), false)
})

test('patchHeaderCwd also rewrites a plain (uncompressed) log', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-move-session-'))
  try {
    const file = path.join(dir, 'session.v4.jsonl')
    fs.writeFileSync(file, [header('/tmp/old'), userMessage].map((r) => JSON.stringify(r)).join('\n') + '\n')
    const result = patchHeaderCwd(file, '/tmp/old', '/tmp/new')
    assert.equal(result.records, 2)
    const records = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(records[0].cwd, '/tmp/new')
    assert.deepEqual(records[1], userMessage)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
