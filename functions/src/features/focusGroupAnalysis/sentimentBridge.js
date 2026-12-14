import { AppError, fail } from '../../core/errors.js'

/** Full-audio window when recording duration is unknown (12 hours). */
export const FULL_AUDIO_END_TIME_MS = 12 * 60 * 60 * 1000
export const DEFAULT_SENTIMENT_TIMEOUT_MS = 120_000

const LABEL_MAP = {
  POS: 'POS',
  POSITIVE: 'POS',
  NEU: 'NEU',
  NEUTRAL: 'NEU',
  NEG: 'NEG',
  NEGATIVE: 'NEG',
}

const isParticipantRecord = (participant) => {
  if (participant?.accessLevel !== undefined && participant?.accessLevel !== null) {
    return Number(participant.accessLevel) === 1
  }
  return ['participant', 'participante'].includes(
    String(participant?.role ?? '').trim().toLowerCase(),
  )
}

const toFiniteNumber = (value) => {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

const roundTo = (value, decimals) => {
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return rounded === 0 ? 0 : rounded
}

/**
 * Normalize a sentiment label from bertweet-base-sentiment-analysis to POS | NEU | NEG.
 *
 * @param {unknown} rawLabel
 * @returns {'POS'|'NEU'|'NEG'}
 */
export function normalizeSentimentLabel(rawLabel) {
  if (rawLabel == null) return 'NEU'
  const key = String(rawLabel).trim().toUpperCase()
  return LABEL_MAP[key] ?? 'NEU'
}

/**
 * Map a normalized label + confidence [0..1] onto [-1..+1] polarity scale.
 *
 * @param {'POS'|'NEU'|'NEG'} label
 * @param {unknown} confidence
 * @returns {number}
 */
export function computePolarityScore(label, confidence) {
  if (label === 'NEU') return 0
  const parsed = toFiniteNumber(confidence)
  const magnitude = parsed === null ? 1 : Math.min(1, Math.max(0, parsed))
  const signed = label === 'NEG' ? -magnitude : magnitude
  return roundTo(signed, 3)
}

/**
 * Normalize raw utterance items returned by sentiment-analysis-api into
 * timeline segments `{ startSec, endSec, score, label, excerpt }`.
 *
 * @param {Array<object>} utterances
 * @param {number} [timeOffsetSec=0]
 * @returns {Array<{ startSec: number, endSec: number, score: number, label: 'POS'|'NEU'|'NEG', excerpt: string }>}
 */
export function normalizeUtterances(utterances, timeOffsetSec = 0) {
  const list = Array.isArray(utterances) ? utterances : []
  const offset = Math.max(0, toFiniteNumber(timeOffsetSec) ?? 0)
  const timeline = []

  for (const utterance of list) {
    if (!utterance || typeof utterance !== 'object') continue

    const timestamp = Array.isArray(utterance.timestamp)
      ? utterance.timestamp
      : [
          utterance.startSec ?? utterance.start,
          utterance.endSec ?? utterance.end,
        ]

    const startRaw = toFiniteNumber(timestamp?.[0])
    const endRaw = toFiniteNumber(timestamp?.[1])
    const startSec = roundTo(Math.max(0, (startRaw ?? 0) + offset), 2)
    const endSec = roundTo(
      Math.max(startSec, (endRaw ?? startRaw ?? 0) + offset),
      2,
    )

    const label = normalizeSentimentLabel(utterance.label ?? utterance.sentiment)
    const score = computePolarityScore(
      label,
      utterance.confidence ?? utterance.score,
    )
    const excerpt = String(
      utterance.text ?? utterance.excerpt ?? utterance.transcript ?? '',
    ).trim()

    timeline.push({ startSec, endSec, score, label, excerpt })
  }

  return timeline.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
}

/**
 * Build deterministic participant label map (`F-001`, `F-002`, ...) from session
 * participant roster, excluding facilitator and observers.
 *
 * @param {object} session
 * @returns {{ participantIds: Set<string>|null, labelsById: Map<string, string> }}
 */
export function buildParticipantLabels(session) {
  const rawParticipants = session?.participants ?? {}
  const entries = Object.entries(rawParticipants)
  if (!entries.length) {
    return { participantIds: null, labelsById: new Map() }
  }

  const eligible = entries
    .filter(
      ([participantId, person]) =>
        participantId !== session?.facilitatorId && isParticipantRecord(person),
    )

  const labelsById = new Map()
  const participantIds = new Set()
  eligible.forEach(([participantId, person], index) => {
    participantIds.add(participantId)
    const existingLabel = String(
      person?.participantLabel ?? person?.label ?? '',
    ).trim()
    labelsById.set(
      participantId,
      existingLabel || `F-${String(index + 1).padStart(3, '0')}`,
    )
  })

  return { participantIds, labelsById }
}

const isAudioCapableTrack = (recording) => {
  if (!recording || typeof recording !== 'object') return false
  const url = typeof recording.url === 'string' ? recording.url.trim() : ''
  if (!url) return false
  const kind = recording.kind ? String(recording.kind).trim().toLowerCase() : 'audio'
  return kind === 'audio' || kind === 'video'
}

/**
 * Extract per-participant audio-capable recording tracks from a Focus Group
 * session record (`recordings: { [userId]: { [topicId]: { url, kind, ... } } }`
 * or `{ [userId]: { url, kind, ... } }`).
 *
 * @param {object} session
 * @returns {Array<{ participantId: string, participantLabel: string, tracks: Array<{ topicId: string, url: string, kind: string, offsetSec: number|null, recordedAt: number }> }>}
 */
export function extractParticipantAudioTracks(session) {
  const recordings = session?.recordings
  if (!recordings || typeof recordings !== 'object') return []

  const { participantIds, labelsById } = buildParticipantLabels(session)
  const tracksByParticipant = new Map()

  const addTrack = (participantId, topicId, recording) => {
    if (!participantId || participantId === session?.facilitatorId) return
    if (participantIds && !participantIds.has(participantId)) return
    if (!isAudioCapableTrack(recording)) return

    if (!tracksByParticipant.has(participantId)) {
      tracksByParticipant.set(participantId, [])
    }
    tracksByParticipant.get(participantId).push({
      topicId: String(topicId ?? recording.topicId ?? 'session'),
      url: recording.url.trim(),
      kind: recording.kind ? String(recording.kind).trim().toLowerCase() : 'audio',
      offsetSec: toFiniteNumber(recording.offsetSec ?? recording.startOffsetSec),
      recordedAt: toFiniteNumber(recording.recordedAt) ?? 0,
    })
  }

  if (Array.isArray(recordings)) {
    recordings.forEach((item, index) => {
      const participantId = item?.participantId ?? item?.userId
      addTrack(participantId, item?.topicId ?? `track-${index}`, item)
    })
  } else {
    Object.entries(recordings).forEach(([userId, entry]) => {
      if (!entry || typeof entry !== 'object') return
      if (typeof entry.url === 'string') {
        addTrack(userId, entry.topicId ?? 'session', entry)
        return
      }
      Object.entries(entry).forEach(([topicId, recording]) => {
        addTrack(userId, topicId, recording)
      })
    })
  }

  const result = []
  let fallbackIndex = labelsById.size
  for (const [participantId, tracks] of tracksByParticipant.entries()) {
    tracks.sort(
      (a, b) => a.recordedAt - b.recordedAt || a.topicId.localeCompare(b.topicId),
    )
    let participantLabel = labelsById.get(participantId)
    if (!participantLabel) {
      fallbackIndex += 1
      participantLabel = `F-${String(fallbackIndex).padStart(3, '0')}`
    }
    result.push({ participantId, participantLabel, tracks })
  }

  return result
}

function readUtterances(payload) {
  const candidates = [
    payload?.data?.utterances_sentiment,
    payload?.utterances_sentiment,
    payload?.data?.utterances,
    payload?.utterances,
  ]
  const present = candidates.find((value) => value != null)
  if (present == null) return []
  if (!Array.isArray(present)) {
    fail('internal', 'Sentiment analysis response did not include utterances')
  }
  return present
}

/**
 * Call RUXAILAB's sentiment-analysis-api `/process` endpoint for one audio URL.
 *
 * @param {object} params
 * @param {string} params.baseUrl
 * @param {string} params.audioUrl
 * @param {number} [params.startTimeMs=0]
 * @param {number} [params.endTimeMs=FULL_AUDIO_END_TIME_MS]
 * @param {number} [params.timeoutMs=DEFAULT_SENTIMENT_TIMEOUT_MS]
 * @param {typeof fetch} [params.fetchImpl=globalThis.fetch]
 * @returns {Promise<Array<object>>}
 */
export async function callSentimentApi({
  baseUrl,
  audioUrl,
  startTimeMs = 0,
  endTimeMs = FULL_AUDIO_END_TIME_MS,
  timeoutMs = DEFAULT_SENTIMENT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    fail('internal', 'Fetch implementation is unavailable')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let response
  try {
    response = await fetchImpl(`${baseUrl}/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: audioUrl,
        start_time_ms: startTimeMs,
        end_time_ms: endTimeMs,
      }),
      signal: controller.signal,
    })
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      fail('deadline-exceeded', 'Sentiment analysis request timed out')
    }
    fail('unavailable', 'Sentiment analysis service is unavailable')
  } finally {
    clearTimeout(timer)
  }

  if (!response?.ok) {
    fail(
      'unavailable',
      `Sentiment analysis API failed (HTTP ${response?.status ?? 'unknown'})`,
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    fail('internal', 'Sentiment analysis API returned invalid JSON')
  }

  if (!payload || payload.status !== 'success') {
    fail(
      'internal',
      `Sentiment analysis failed: ${payload?.error || payload?.message || 'Unknown error'}`,
    )
  }

  return readUtterances(payload)
}

/**
 * Bridge a Focus Group session's participant audio recordings with
 * `sentiment-analysis-api` and return a normalized per-participant timeline.
 *
 * @param {object} params
 * @param {object} params.session - Focus Group session record (must include `sessionId`)
 * @param {string} [params.baseUrl] - TRANSCRIPTION_SENTIMENT_API_BASE_URL
 * @param {number} [params.timeoutMs]
 * @param {typeof fetch} [params.fetchImpl]
 * @param {number} [params.now]
 * @returns {Promise<{
 *   sessionId: string,
 *   participants: Array<{
 *     participantId: string,
 *     participantLabel: string,
 *     timeline: Array<{ startSec: number, endSec: number, score: number, label: 'POS'|'NEU'|'NEG', excerpt: string }>
 *   }>,
 *   generatedAt: string
 * }>}
 */
export async function runSentimentBridge({
  session,
  baseUrl,
  timeoutMs = DEFAULT_SENTIMENT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  now,
}) {
  const sessionId = session?.sessionId
  if (!sessionId) {
    fail('invalid-argument', 'sessionId is required')
  }

  const generatedAt = new Date(now ?? Date.now()).toISOString()
  const participantTracks = extractParticipantAudioTracks(session)
  if (!participantTracks.length) {
    return { sessionId, participants: [], generatedAt }
  }

  const normalizedBaseUrl = String(baseUrl ?? '').trim().replace(/\/$/, '')
  if (!normalizedBaseUrl) {
    fail(
      'failed-precondition',
      'TRANSCRIPTION_SENTIMENT_API_BASE_URL is not configured',
    )
  }

  const participants = []
  for (const { participantId, participantLabel, tracks } of participantTracks) {
    const timeline = []
    let accumulatedOffsetSec = 0

    for (const track of tracks) {
      const trackOffsetSec =
        track.offsetSec !== null ? track.offsetSec : accumulatedOffsetSec
      const utterances = await callSentimentApi({
        baseUrl: normalizedBaseUrl,
        audioUrl: track.url,
        timeoutMs,
        fetchImpl,
      })
      const segments = normalizeUtterances(utterances, trackOffsetSec)
      timeline.push(...segments)

      if (segments.length) {
        const trackMaxEnd = Math.max(...segments.map((seg) => seg.endSec))
        accumulatedOffsetSec = Math.max(accumulatedOffsetSec, trackMaxEnd)
      }
    }

    timeline.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
    participants.push({
      participantId,
      participantLabel,
      timeline,
    })
  }

  return { sessionId, participants, generatedAt }
}

export { AppError }
