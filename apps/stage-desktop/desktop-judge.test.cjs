const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createTypeSafeJudge, normalizeConversation } = require('./desktop-judge.cjs')

test('distinguishes a Jev transport failure, HTTP failure, and a later valid result', async () => {
  let attempt = 0
  const judge = createTypeSafeJudge({ fetchImpl: async () => {
    attempt++
    if (attempt === 1) throw new Error('synthetic network failure')
    if (attempt === 2) return new Response(undefined, { status: 503 })
    return Response.json({ answers: { select: { type: 'choice', choice: 'NONE' } } })
  } })
  const input = { environment: {}, candidates: [{ id: 'c1', target: {} }] }
  for (const expected of ['network-error', 'http-error', 'ok'])
    assert.equal((await judge.judgeAttention(input, undefined, 'fixture')).status, expected)
  assert.equal(attempt, 3)
})

test('spatial questions bind the selected candidate and exact frame; uncertain or invalid regions preserve Choice', async () => {
  let choice = 'c2', box = { left: .2, top: .2, right: .6, bottom: .6 }, confidence = .9, existence = .95
  let request
  const judge = createTypeSafeJudge({ fetchImpl: async (_url, init) => {
    request = JSON.parse(init.body)
    const answers = { select: { type: 'choice', choice } }
    for (const id of ['c1', 'c2']) {
      answers[`region_${id}_current`] = { type: 'box', box, confidence }
      answers[`exists_region_${id}_current`] = { type: 'noul', noul: existence }
    }
    return Response.json({ answers })
  } })
  const input = { candidates: ['c1', 'c2'].map((id, i) => ({ id, source: 'foreground', target: {},
    frames: [{ state: 'current', sequence: i + 1, at: 1000 + i, sourceStamp: `s${i}`, geometry: '96:800:600', width: 800, height: 600, jpeg: '/9j/2Q==' }] })) }
  const run = () => judge.judgeAttention(input, undefined, 'fixture')
  const valid = await run()
  assert.equal(Object.values(request.questions).filter(q => q.type === 'box').length, 2)
  assert.equal(valid.regions[0].sequence, 2)
  assert.equal(valid.regions[0].assetId, request.state.candidates[1].frames[0].image)
  for (const invalid of [{ left: -.1, top: .2, right: .5, bottom: .6 }, { left: .5, top: .2, right: .4, bottom: .6 },
    { left: 0, top: 0, right: 1, bottom: 1 }, { left: .2, top: .2, right: .201, bottom: .201 },
    { left: NaN, top: 0, right: .5, bottom: .5 }, null]) {
    box = invalid
    const result = await run(); assert.equal(result.choice, 'c2'); assert.equal(result.regions, undefined)
  }
  box = { left: .2, top: .2, right: .6, bottom: .6 }
  confidence = undefined; assert.equal((await run()).regions, undefined)
  confidence = .9; existence = .4; assert.equal((await run()).regions, undefined)
  existence = .95; choice = 'NONE'; assert.equal((await run()).regions, undefined)
})

test('attention sends an independent Noul and a score for each candidate, with separate image assets', async () => {
  let request, headers, selection = 'c2'
  const judge = createTypeSafeJudge({ fetchImpl: async (_url, init) => {
    request = JSON.parse(init.body); headers = init.headers
    return Response.json({ answers: {
      select: { type: 'choice', choice: selection }, worthwhile: { type: 'noul', noul: 0.13 },
      inclination_c1: { type: 'score', score: 0 }, inclination_c2: { type: 'score', score: 1.67 },
    }, usage: { input_tokens: 120, output_tokens: 10 } })
  } })
  const target = { app: 'fixture', title: 'Public fixture', text: 'Synthetic data' }
  const frame = { jpeg: '/9j/2Q==', width: 384, height: 384, state: 'current', observedAt: '2026-11-28T00:00:00.000Z' }
  const input = { environment: {}, candidates: ['c1','c2'].map(id => ({ id, source: 'foreground', target, frames: [frame] })) }
  const outcome = await judge.judgeAttention(input, undefined, 'test-key')
  assert.equal(request.model, 'jev-1.14.0')
  assert.equal(headers['TypeSafe-Danger-Zone-Images'], 'true')
  assert.deepEqual(Object.keys(request.questions.select.criteria), ['c1','c2','NONE'])
  assert.equal(request.questions.worthwhile.type, 'noul')
  assert.deepEqual(request.state.candidates.map(c => request.assets[c.frames[0].image].data_base64), [frame.jpeg, frame.jpeg])
  assert.deepEqual({ status: outcome.status, choice: outcome.choice, worthwhile: outcome.worthwhile, inclination: outcome.inclination },
    { status: 'ok', choice: 'c2', worthwhile: 0.13, inclination: 2 })
  selection = 'outside'
  assert.equal((await judge.judgeAttention(input, undefined, 'test-key')).status, 'invalid-choice')
  assert.equal((await judge.judgeAttention({ ...input, candidates: [{ ...input.candidates[0], frames: [{ ...frame, width: 279 }] }] }, undefined, 'test-key')).status, 'invalid-request')
})
test('emotion: normal Choice and Score, accepting only conversational input', async () => {
  const conversation = [{ speaker: 'user', text: 'You look great today' }, { speaker: 'aisling', text: 'W-what? Stop it...' }]
  const desktop = { focus: { app: 'Code', title: 'main.ts', text: 'x'.repeat(3000) }, media: [{ app: 'Spotify', title: 'Song', artist: 'A' }], mic: [], idleSeconds: 3 }
  let requests = []
  let answers = {
    emotion: { type: 'choice', choice: 'shy', confidence: 0.8, probabilities: {} },
    intensity: { type: 'score', score: 1.5, confidence: 0.7, probabilities: {} },
  }
  const judge = createTypeSafeJudge({ fetchImpl: async (_url, options) => {
    requests.push(JSON.parse(options.body))
    assert.ok(options.signal instanceof AbortSignal)
    return new Response(JSON.stringify({ answers }))
  } })

  assert.deepEqual(await judge.judgeEmotion({ conversation }, undefined, 'key'), { emotion: 'shy', confidence: 0.8, intensity: 0.5 })
  const [plain] = requests
  assert.deepEqual(Object.keys(plain.questions), ['emotion', 'intensity'])
  assert.equal(plain.questions.emotion.type, 'choice')
  assert.deepEqual(Object.keys(plain.questions.emotion.criteria), ['joy', 'sad', 'angry', 'surprised', 'shy'])
  assert.equal(plain.questions.intensity.type, 'score')
  assert.equal(plain.questions.intensity.criteria.length, 4)
  assert.deepEqual(plain.state, { conversation })

  await judge.judgeEmotion({ conversation, desktop }, undefined, 'key')
  assert.deepEqual(requests[1].state, { conversation })

  for (const bad of [
    { ...answers, emotion: { ...answers.emotion, choice: 'neutral' } },
    { ...answers, emotion: { ...answers.emotion, confidence: 1.5 } },
    { ...answers, intensity: { ...answers.intensity, score: 4 } },
    { ...answers, intensity: { type: 'noul', noul: 0.5 } },
    { emotion: answers.emotion },
  ]) {
    answers = bad
    await assert.rejects(judge.judgeEmotion({ conversation }, undefined, 'key'), /invalid/)
  }
  const originalKey = process.env.TYPESAFE_API_KEY
  delete process.env.TYPESAFE_API_KEY
  try { await assert.rejects(judge.judgeEmotion({ conversation }), /no Jev API Key/) }
  finally { if (originalKey !== undefined) process.env.TYPESAFE_API_KEY = originalKey }
})

test('conversation from the renderer is validated and capped', () => {
  assert.deepEqual(normalizeConversation('nope'), [])
  const turns = Array.from({ length: 12 }, (_, i) => ({ speaker: i % 2 ? 'aisling' : 'user', text: `t${i}` }))
  assert.equal(normalizeConversation(turns).length, 8)
  assert.deepEqual(normalizeConversation([{ speaker: 'system', text: 'x' }, { speaker: 'user', text: '  ' }, { speaker: 'user', text: 1 }]), [])
  assert.equal(normalizeConversation([{ speaker: 'aisling', text: 'y'.repeat(1000) }])[0].text.length, 600)
  assert.deepEqual(normalizeConversation([
    { speaker: 'aisling', text: 'desktop', activityDerived: true },
    { speaker: 'aisling', text: 'legacy desktop', autonomousContext: {} },
    { speaker: 'user', text: 'ordinary' },
  ]), [{ speaker: 'user', text: 'ordinary' }])
})
