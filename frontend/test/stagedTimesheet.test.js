import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyReceipt, readDraft, writeDraft } from '../src/stagedTimesheet.ts'

const eventId = 'fixture-occurrence'
const response = (values) => ({ status: 'ok', created: [], skipped: [], errors: [], ...values })

test('matches a created or previously confirmed response to the exact occurrence', () => {
  assert.equal(classifyReceipt(eventId, response({ created: [{ eventId }] })).kind, 'created')
  assert.equal(classifyReceipt(eventId, response({ skipped: [{ eventId, reason: 'already submitted' }] })).kind, 'confirmed')
  assert.equal(classifyReceipt(eventId, response({ created: [{ eventId: 'other' }] })).kind, 'held')
  assert.equal(classifyReceipt(eventId, response({ created: [{ eventId }], skipped: [{ eventId }] })).kind, 'held')
  assert.equal(classifyReceipt(eventId, response({ skipped: [{ eventId, reason: 'already linked in Teamwork' }] })).kind, 'not-sent')
})

test('holds malformed and unconfirmed results, including contradictory timeout wording', () => {
  const error = 'Batch time limit reached; no Teamwork write sent for this entry.'
  const withError = (row) => response({ status: 'partial', errors: [{ eventId, ...row }] })
  assert.equal(classifyReceipt(eventId, withError({ error })).kind, 'not-sent')
  assert.equal(classifyReceipt(eventId, withError({ delivery: 'not-sent', error: 'Fixture' })).kind, 'not-sent')
  assert.equal(classifyReceipt(eventId, withError({ error, delivery: 'unconfirmed' })).kind, 'held')
  assert.equal(classifyReceipt(eventId, withError({ error: 'unexpected: no Teamwork write sent' })).kind, 'held')
  for (const malformed of [null, {}, response({}), response({ created: 'invalid' })]) {
    assert.equal(classifyReceipt(eventId, malformed).kind, 'held')
  }
})

test('weekly draft restores explicit false, skips and the selected Desk ticket only', () => {
  const values = new Map()
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  const ticket = { id: 44, subject: 'Synthetic ticket' }
  const row = { projectId: 42, taskId: 41, matched: true, skip: true, billable: false, ticket }
  writeDraft(storage, 'week1', new Map([[eventId, row]]))
  assert.deepEqual(readDraft(storage, 'week1').get(eventId), row)
  assert.equal(readDraft(storage, 'week2').size, 0)
  storage.setItem('bad', JSON.stringify({ invalid: { taskId: '41', projectId: 42 } }))
  assert.equal(readDraft(storage, 'bad').size, 0)
})
