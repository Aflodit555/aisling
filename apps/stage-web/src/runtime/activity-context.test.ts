import { createHash } from 'node:crypto'
import { createUserTextStimulus, type DesktopActivitySnapshot } from '@aisling/core'
import { expect, it } from 'vitest'
import { createSituationWorkingState, isSituationCorrection, SITUATION_LIMITS } from './situation-working-state'

function setup() {
  let now = 120_000
  const state = createSituationWorkingState({ now: () => now })
  state.setEnabled(true)
  function sample(hwnd: string, text: string, title = hwnd, generation = 1) {
    const frame: DesktopActivitySnapshot = { capturedAt: ++now, targetHwnd: hwnd, sequence: now,
      sourceStamp: 'test/' + hwnd + '/12:99:123:' + generation, geometry: '96:600:480',
      focus: { app: 'Test editor', title, text }, textFingerprint: createHash('sha256').update(text).digest('hex'),
      idleSeconds: 0, mic: [], headphones: '', media: [] }
    state.observe(frame)
  }
  const query = (text: string) => {
    const content = state.contextFor(createUserTextStimulus({ source: 'test', text }))
    return content ? JSON.parse(content) : undefined
  }
  const inventory = () => state.answerActivityObservation(createUserTextStimulus({
    source: 'test', text: 'Based on your desktop observations, what did I do?',
  }))
  return { state, sample, query, inventory, advance: (ms: number) => { now += ms } }
}

it('locally associates one parked observation by a unique exact key for progress questions', () => {
  const { query, sample } = setup()
  sample('123', 'PLAN-310 displayed only in the notes window.')
  sample('124', 'PLAN-310 current status.')
  expect(query('What is the current progress?')).toMatchObject({ mode: 'observation-only',
    linkedObservation: { basis: 'shared-key', excerpt: 'PLAN-310 displayed only in the notes window.' } })
  expect(query('What is on the current page?').linkedObservation).toBeUndefined()
  expect(query('Anything interesting this weekend?')).toBeUndefined()
  sample('125', 'PLAN-310 current status.')
  expect(query('What is the current progress?').linkedObservation).toBeUndefined()
})

it('uses an exact user association report with the two local excerpts and drops it after corrections', () => {
  const { state, query, sample } = setup()
  sample('123', 'A separate observation.', 'Notes')
  sample('124', 'A checklist.', 'Status')
  const report = 'The current window and "Notes" are part of the same task.'
  expect(isSituationCorrection(report)).toBe(true)
  state.feedback(report, state.currentScope())
  expect(query('What is the current task?')).toMatchObject({
    userReport: { kind: 'user-report', excerpt: report }, linkedObservation: { basis: 'user-report', excerpt: 'A separate observation.' },
  })
  state.feedback('Correction for the current task: Notes is unrelated.', state.currentScope())
  expect(query('What is the current task?').linkedObservation).toBeUndefined()
})

it('requires exact foreground return to recover a scoped report, including same-title window generation', () => {
  const { state, query, sample, inventory } = setup()
  sample('123', 'Interface shows an open draft.', 'Status')
  state.feedback('The current task is paused.', state.currentScope())
  sample('124', 'Unrelated document.', 'Status')
  expect(inventory()).not.toContain('task is paused')
  sample('125', 'Another unrelated document.', 'Third window')
  sample('123', 'Interface shows an open draft.', 'Status')
  expect(query('What is the current task?')).toMatchObject({ observationGap: true, userReport: { excerpt: 'The current task is paused.' } })
  expect(inventory()).toContain('task is paused')
  sample('123', 'Interface shows an open draft.', 'Status', 2)
  expect(inventory()).not.toContain('task is paused')
})

it('uses observed display only, expires old content and avoids unrelated or missing input', () => {
  const { query, sample, advance, inventory, state } = setup()
  sample('123', 'Editor displays a draft of sample.ts.')
  expect(inventory()).toContain('Editor displays a draft of sample.ts.')
  expect(query('I am fixing sample.ts')).toMatchObject({ mode: 'observation-only', activityReference: { kind: 'current-user' } })
  expect(query('I am fixing other.ts')).toBeUndefined()
  advance(SITUATION_LIMITS.freshnessMs + 1)
  expect(inventory()).toContain('don’t have a verifiable recent desktop observation')
  expect(query('What is the current activity?')).toBeUndefined()
  sample('123', 'Editor displays a different file.')
  state.observe(undefined)
  expect(inventory()).toContain('don’t have a verifiable recent desktop observation')
})
