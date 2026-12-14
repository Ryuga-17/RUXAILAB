import { jest } from '@jest/globals'

const mockStudies = new Map()
const mockAnswers = new Map()
const mockUsers = new Map()
const updates = []

const snap = (id, data) => ({
  id,
  exists: data !== undefined,
  data: () => data,
})

const mockDb = {
  collection: jest.fn((collectionName) => ({
    doc: jest.fn((id) => ({
      get: jest.fn(() => {
        if (collectionName === 'tests') {
          return Promise.resolve(snap(id, mockStudies.get(id)))
        }
        if (collectionName === 'answers') {
          return Promise.resolve(snap(id, mockAnswers.get(id)))
        }
        if (collectionName === 'users') {
          return Promise.resolve(snap(id, mockUsers.get(id)))
        }
        throw new Error(`Unexpected collection: ${collectionName}`)
      }),
      update: jest.fn((data) => {
        updates.push({ collectionName, id, data })
        return Promise.resolve()
      }),
    })),
  })),
}

jest.unstable_mockModule('../src/core/firebase/f.firebase.js', () => ({
  admin: {
    firestore: Object.assign(jest.fn(() => mockDb), {
      FieldValue: { serverTimestamp: jest.fn(() => 'SERVER_TIMESTAMP') },
    }),
  },
  functions: {
    onCall: jest.fn((options) => options.handler),
    https: {
      HttpsError: class HttpsError extends Error {
        constructor(code, message) {
          super(message)
          this.code = code
        }
      },
    },
  },
}))

const { runFocusGroupSentiment, resetSentimentRateLimit } = await import(
  '../src/https/focusGroupSentiment.js'
)
const {
  runSentimentBridge,
  normalizeUtterances,
  extractParticipantAudioTracks,
} = await import('../src/features/focusGroupAnalysis/sentimentBridge.js')

const request = (uid, data) => ({ auth: uid ? { uid } : null, data })

const study = (overrides = {}) => ({
  testAdmin: { userDocId: 'facilitator' },
  answersDocId: 'a1',
  studyRoleMap: {},
  ...overrides,
})

const session = (overrides = {}) => ({
  facilitatorId: 'facilitator',
  participants: {
    facilitator: { accessLevel: 0, role: 'Facilitator' },
    p1: { accessLevel: 1, role: 'Participant' },
    p2: { accessLevel: 1, role: 'Participant', participantLabel: 'F-009' },
    observer: { accessLevel: 3, role: 'Observer' },
  },
  recordings: {
    facilitator: {
      'topic-1': { url: 'https://storage.test/facilitator.webm', kind: 'audio' },
    },
    observer: {
      'topic-1': { url: 'https://storage.test/observer.webm', kind: 'audio' },
    },
    p1: {
      'topic-1': {
        url: 'https://storage.test/p1-t1.webm',
        kind: 'audio',
        recordedAt: 1000,
      },
      'topic-2': {
        url: 'https://storage.test/p1-t2.webm',
        kind: 'audio',
        recordedAt: 2000,
      },
    },
    p2: {
      url: 'https://storage.test/p2.webm',
      kind: 'video',
      recordedAt: 1500,
    },
  },
  ...overrides,
})

describe('sentimentBridge helpers', () => {
  it('normalizes bertweet labels and confidence onto [-1, 1] polarity scores', () => {
    const timeline = normalizeUtterances(
      [
        { label: 'POS', text: ' Loved the flow ', confidence: 0.9124, timestamp: [2, 5.5] },
        { label: 'NEU', text: 'It loads fine', confidence: 0.88, timestamp: [6, 8] },
        { label: 'NEG', text: 'Too confusing', confidence: 0.75, timestamp: [9, 12] },
      ],
      10,
    )

    expect(timeline).toEqual([
      { startSec: 12, endSec: 15.5, score: 0.912, label: 'POS', excerpt: 'Loved the flow' },
      { startSec: 16, endSec: 18, score: 0, label: 'NEU', excerpt: 'It loads fine' },
      { startSec: 19, endSec: 22, score: -0.75, label: 'NEG', excerpt: 'Too confusing' },
    ])
  })

  it('extracts only eligible participant audio-capable tracks with F-00x labels', () => {
    const tracks = extractParticipantAudioTracks(session())
    expect(tracks).toEqual([
      {
        participantId: 'p1',
        participantLabel: 'F-001',
        tracks: [
          {
            topicId: 'topic-1',
            url: 'https://storage.test/p1-t1.webm',
            kind: 'audio',
            offsetSec: null,
            recordedAt: 1000,
          },
          {
            topicId: 'topic-2',
            url: 'https://storage.test/p1-t2.webm',
            kind: 'audio',
            offsetSec: null,
            recordedAt: 2000,
          },
        ],
      },
      {
        participantId: 'p2',
        participantLabel: 'F-009',
        tracks: [
          {
            topicId: 'session',
            url: 'https://storage.test/p2.webm',
            kind: 'video',
            offsetSec: null,
            recordedAt: 1500,
          },
        ],
      },
    ])
  })

  it('returns an empty timeline cleanly when no audio tracks exist', async () => {
    const fetchMock = jest.fn()
    const result = await runSentimentBridge({
      session: { sessionId: 'session-1', participants: { p1: { accessLevel: 1 } } },
      baseUrl: '',
      fetchImpl: fetchMock,
      now: Date.UTC(2026, 11, 13, 12, 0, 0),
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      sessionId: 'session-1',
      participants: [],
      generatedAt: '2026-12-13T12:00:00.000Z',
    })
  })
})

describe('runFocusGroupSentiment', () => {
  const originalFetch = global.fetch
  const savedBaseUrl = process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL

  beforeEach(() => {
    jest.clearAllMocks()
    resetSentimentRateLimit()
    mockStudies.clear()
    mockAnswers.clear()
    mockUsers.clear()
    updates.length = 0
    process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL = 'http://sentiment.test'
  })

  afterEach(() => {
    global.fetch = originalFetch
    if (savedBaseUrl === undefined) {
      delete process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL
    } else {
      process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL = savedBaseUrl
    }
  })

  it('requires authentication and valid arguments', async () => {
    await expect(
      runFocusGroupSentiment(
        request(null, { studyId: 's1', answersDocId: 'a1', sessionId: 'session-1' }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'unauthenticated' }))

    await expect(
      runFocusGroupSentiment(request('facilitator', { studyId: 's1' })),
    ).rejects.toThrow(expect.objectContaining({ code: 'invalid-argument' }))
  })

  it('denies non-facilitator callers and mismatched answers documents', async () => {
    mockStudies.set('s1', study({ studyRoleMap: { participant: 1 } }))
    mockAnswers.set('a1', { sessions: { 'session-1': session() } })

    await expect(
      runFocusGroupSentiment(
        request('participant', {
          studyId: 's1',
          answersDocId: 'a1',
          sessionId: 'session-1',
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'permission-denied' }))

    mockStudies.set('s1', study({ answersDocId: 'other-answer' }))
    await expect(
      runFocusGroupSentiment(
        request('facilitator', {
          studyId: 's1',
          answersDocId: 'a1',
          sessionId: 'session-1',
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'permission-denied' }))
  })

  it('processes multi-participant audio tracks, normalizes timeline, and persists in Firestore', async () => {
    mockStudies.set('s1', study())
    mockAnswers.set('a1', {
      sessions: {
        'session-1': session({
          analysis: { perTopic: { 'topic-1': { summary: 'Existing' } } },
        }),
      },
    })

    global.fetch = jest.fn(async (_url, options) => {
      const body = JSON.parse(options.body)
      if (body.url === 'https://storage.test/p1-t1.webm') {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              utterances_sentiment: [
                { label: 'POS', text: 'Great onboarding', confidence: 0.9, timestamp: [0, 10] },
              ],
            },
          }),
        }
      }
      if (body.url === 'https://storage.test/p1-t2.webm') {
        return {
          ok: true,
          json: async () => ({
            status: 'success',
            data: {
              utterances_sentiment: [
                { label: 'NEG', text: 'Checkout felt slow', confidence: 0.8, timestamp: [2, 7] },
              ],
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          status: 'success',
          data: {
            utterances_sentiment: [
              { label: 'NEU', text: 'Looks standard', confidence: 0.7, timestamp: [1, 5] },
            ],
          },
        }),
      }
    })

    const result = await runFocusGroupSentiment(
      request('facilitator', {
        studyId: 's1',
        answersDocId: 'a1',
        sessionId: 'session-1',
      }),
    )

    expect(global.fetch).toHaveBeenCalledTimes(3)
    expect(result.sessionId).toBe('session-1')
    expect(typeof result.generatedAt).toBe('string')
    expect(result.participants).toEqual([
      {
        participantId: 'p1',
        participantLabel: 'F-001',
        timeline: [
          { startSec: 0, endSec: 10, score: 0.9, label: 'POS', excerpt: 'Great onboarding' },
          { startSec: 12, endSec: 17, score: -0.8, label: 'NEG', excerpt: 'Checkout felt slow' },
        ],
      },
      {
        participantId: 'p2',
        participantLabel: 'F-009',
        timeline: [
          { startSec: 1, endSec: 5, score: 0, label: 'NEU', excerpt: 'Looks standard' },
        ],
      },
    ])

    expect(updates).toHaveLength(1)
    expect(updates[0].data).toEqual({
      'sessions.session-1.analysis.sentimentTimeline': result,
    })
  })

  it('handles missing or empty audio tracks cleanly without calling sentiment API', async () => {
    delete process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL
    mockStudies.set('s1', study())
    mockAnswers.set('a1', {
      sessions: {
        'session-1': session({ recordings: {} }),
      },
    })
    global.fetch = jest.fn()

    const result = await runFocusGroupSentiment(
      request('facilitator', {
        studyId: 's1',
        answersDocId: 'a1',
        sessionId: 'session-1',
      }),
    )

    expect(global.fetch).not.toHaveBeenCalled()
    expect(result.participants).toEqual([])
    expect(updates).toHaveLength(1)
  })

  it('fails with failed-precondition when audio exists and sentiment API URL is missing', async () => {
    delete process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL
    mockStudies.set('s1', study())
    mockAnswers.set('a1', { sessions: { 'session-1': session() } })

    await expect(
      runFocusGroupSentiment(
        request('facilitator', {
          studyId: 's1',
          answersDocId: 'a1',
          sessionId: 'session-1',
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'failed-precondition' }))
    expect(updates).toHaveLength(0)
  })

  it('maps upstream API timeout and HTTP errors to structured HttpsErrors', async () => {
    mockStudies.set('s1', study())
    mockAnswers.set('a1', { sessions: { 'session-1': session() } })

    global.fetch = jest.fn(async () => {
      const err = new Error('The operation timed out')
      err.name = 'AbortError'
      throw err
    })
    await expect(
      runFocusGroupSentiment(
        request('facilitator', {
          studyId: 's1',
          answersDocId: 'a1',
          sessionId: 'session-1',
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'deadline-exceeded' }))

    global.fetch = jest.fn(async () => ({ ok: false, status: 502 }))
    await expect(
      runFocusGroupSentiment(
        request('facilitator', {
          studyId: 's1',
          answersDocId: 'a1',
          sessionId: 'session-1',
        }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'unavailable' }))
    expect(updates).toHaveLength(0)
  })
})
