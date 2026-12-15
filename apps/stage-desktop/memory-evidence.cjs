const { createHash } = require('node:crypto')
const { eligibleConversationEvidence } = require('./memory-text.mjs')
const { isObservationId, isObservationRef, observationKey, observationLine, validObservation } = require('./observation-contract.mjs')

const messageDigest = message => createHash('sha256').update(JSON.stringify(message)).digest('hex')

function readConversationSessions(data) {
  const { sessions } = JSON.parse(data['aisling.conversations.v1'] || '{"sessions":[]}')
  if (!Array.isArray(sessions)) throw new Error('conversation-invalid')
  return sessions
}

function observationRecords(data) {
  try {
    const rows = JSON.parse(data[observationKey] || '[]')
    return Array.isArray(rows) ? rows.filter(validObservation) : []
  } catch { return [] }
}

function observationRef(record) {
  return { sessionId: record.id, messageIndex: 0, digest: messageDigest(record) }
}

function sourceMessageLookup(data, { physical = false } = {}) {
  const sessions = new Map()
  for (const session of readConversationSessions(data))
    sessions.set(session.id, sessions.has(session.id) ? null : session)
  const records = new Map()
  for (const row of observationRecords(data))
    records.set(row.id, records.has(row.id) ? null : { row, digest: undefined })

  return ref => {
    if (!ref) return
    if (isObservationId(ref.sessionId)) {
      if (!isObservationRef(ref)) return
      const entry = records.get(ref.sessionId)
      if (!entry || (entry.digest ??= messageDigest(entry.row)) !== ref.digest) return
      const observation = entry.row
      if (ref.messageIndex === 0) return { kind: 'observation', observation, content: observation.states.map(state => state.value).join('\n') }
      const line = observationLine(observation, ref.messageIndex)
      if (line) return { kind: 'observation', observation, sampleIndex: line.sampleIndex, lineIndex: line.lineIndex, content: line.text }
      return
    }
    const messages = sessions.get(ref.sessionId)?.messages
    const message = Array.isArray(messages) ? messages[ref.messageIndex] : undefined
    if ((physical ? message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string'
      : eligibleConversationEvidence(message))
      && messageDigest(message) === ref.digest) return message
  }
}

const sourceLookup = data => {
  const lookup = sourceMessageLookup(data)
  return ref => !!lookup(ref)
}

function currentSources(refs, data) {
  return Array.isArray(refs) && refs.length > 0 && refs.every(sourceLookup(data))
}

module.exports = { messageDigest, readConversationSessions, sourceMessageLookup, sourceLookup, currentSources, observationRecords, observationRef }
