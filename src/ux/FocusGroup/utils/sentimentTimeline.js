/**
 * Pure helpers for the Focus Group per-participant audio sentiment timeline.
 */

export const PARTICIPANT_SERIES_COLORS = [
  '#1976D2',
  '#2E7D32',
  '#ED6C02',
  '#9C27B0',
  '#00838F',
  '#D32F2F',
  '#5D4037',
  '#303F9F',
]

/**
 * Format elapsed session seconds as `mm:ss`.
 *
 * @param {number} seconds
 * @returns {string}
 */
export function formatSessionTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const isParticipantRecord = (person) => {
  if (person?.accessLevel !== undefined && person?.accessLevel !== null) {
    return Number(person.accessLevel) === 1
  }
  return ['participant', 'participante'].includes(
    String(person?.role ?? '')
      .trim()
      .toLowerCase(),
  )
}

const isAudioCapableRecording = (recording) => {
  if (!recording || typeof recording !== 'object') return false
  const url = typeof recording.url === 'string' ? recording.url.trim() : ''
  if (!url) return false
  const kind = recording.kind
    ? String(recording.kind).trim().toLowerCase()
    : 'audio'
  return kind === 'audio' || kind === 'video'
}

/**
 * Determine whether a Focus Group session contains at least one participant
 * audio-capable recording URL.
 *
 * @param {object|null|undefined} session
 * @returns {boolean}
 */
export function hasSessionAudioRecordings(session) {
  const recordings = session?.recordings
  if (!recordings || typeof recordings !== 'object') return false

  const rawParticipants = session?.participants ?? {}
  const hasRoster = Object.keys(rawParticipants).length > 0
  const eligibleIds = hasRoster
    ? new Set(
        Object.entries(rawParticipants)
          .filter(
            ([id, person]) =>
              id !== session?.facilitatorId && isParticipantRecord(person),
          )
          .map(([id]) => id),
      )
    : null

  const isEligibleUser = (userId) => {
    if (!userId || userId === session?.facilitatorId) return false
    return !eligibleIds || eligibleIds.has(userId)
  }

  if (Array.isArray(recordings)) {
    return recordings.some(
      (item) =>
        isEligibleUser(item?.participantId ?? item?.userId) &&
        isAudioCapableRecording(item),
    )
  }

  return Object.entries(recordings).some(([userId, entry]) => {
    if (!isEligibleUser(userId) || !entry || typeof entry !== 'object') {
      return false
    }
    if (typeof entry.url === 'string') {
      return isAudioCapableRecording(entry)
    }
    return Object.values(entry).some((recording) =>
      isAudioCapableRecording(recording),
    )
  })
}

/**
 * Build Chart.js line datasets for visible Focus Group participants.
 *
 * @param {object|null|undefined} sentimentTimeline
 * @param {Set<string>|Array<string>} [hiddenParticipantIds]
 * @returns {{ datasets: Array<object> }}
 */
export function buildSentimentChartData(
  sentimentTimeline,
  hiddenParticipantIds = [],
) {
  const hiddenSet =
    hiddenParticipantIds instanceof Set
      ? hiddenParticipantIds
      : new Set(hiddenParticipantIds)

  const participants = Array.isArray(sentimentTimeline?.participants)
    ? sentimentTimeline.participants
    : []

  const datasets = participants
    .map((participant, index) => {
      const id = participant?.participantId ?? `participant-${index}`
      if (hiddenSet.has(id)) return null

      const color =
        PARTICIPANT_SERIES_COLORS[index % PARTICIPANT_SERIES_COLORS.length]
      const label = participant?.participantLabel || id
      const timeline = Array.isArray(participant?.timeline)
        ? participant.timeline
        : []

      return {
        label,
        participantId: id,
        borderColor: color,
        backgroundColor: color,
        pointBackgroundColor: color,
        pointBorderColor: '#FFFFFF',
        pointBorderWidth: 2,
        pointRadius: 5,
        pointHoverRadius: 7,
        borderWidth: 2,
        tension: 0.25,
        fill: false,
        data: timeline.map((segment) => ({
          x: Number(segment.startSec) || 0,
          y: Number(segment.score) || 0,
          segment,
          participantLabel: label,
        })),
      }
    })
    .filter(Boolean)

  return { datasets }
}
