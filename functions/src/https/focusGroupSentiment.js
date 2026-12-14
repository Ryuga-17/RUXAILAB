import { admin, functions } from '../core/firebase/f.firebase.js'
import { toHttpsError } from '../core/errors.js'
import { runSentimentBridge } from '../features/focusGroupAnalysis/sentimentBridge.js'

const ACCESS_LEVEL_ADMIN = 0
const MAX_REQUESTS_PER_MINUTE = 10
const RATE_WINDOW_MS = 60_000
const rateLimitBuckets = new Map()

const error = (code, message) => new functions.https.HttpsError(code, message)
const getData = (request) => request?.data || request || {}

function isFacilitator({ study, uid, isSuperAdmin }) {
  if (isSuperAdmin) return true
  if (study?.testAdmin?.userDocId === uid) return true
  return study?.studyRoleMap?.[uid] === ACCESS_LEVEL_ADMIN
}

function assertRateLimit(uid) {
  const now = Date.now()
  const recent = (rateLimitBuckets.get(uid) ?? []).filter(
    (timestamp) => now - timestamp < RATE_WINDOW_MS,
  )
  if (recent.length >= MAX_REQUESTS_PER_MINUTE) {
    throw error(
      'resource-exhausted',
      'Please wait before running audio sentiment analysis again',
    )
  }
  recent.push(now)
  rateLimitBuckets.set(uid, recent)
}

export function resetSentimentRateLimit() {
  rateLimitBuckets.clear()
}

export const runFocusGroupSentiment = functions.onCall({
  options: { timeoutSeconds: 300 },
  handler: async (request) => {
    const uid = request?.auth?.uid
    if (!uid) throw error('unauthenticated', 'Authentication is required')

    const { studyId, answersDocId, sessionId } = getData(request)
    if (!studyId || !answersDocId || !sessionId) {
      throw error(
        'invalid-argument',
        'studyId, answersDocId, and sessionId are required',
      )
    }

    const db = admin.firestore()
    const [studySnap, userSnap] = await Promise.all([
      db.collection('tests').doc(studyId).get(),
      db.collection('users').doc(uid).get(),
    ])
    if (!studySnap.exists) throw error('not-found', 'Study not found')

    const study = studySnap.data()
    const isSuperAdmin = userSnap.exists && userSnap.data()?.accessLevel === 0
    if (!isFacilitator({ study, uid, isSuperAdmin })) {
      throw error(
        'permission-denied',
        'Only the facilitator can run audio sentiment analysis',
      )
    }
    if (study.answersDocId !== answersDocId) {
      throw error(
        'permission-denied',
        'The answer document does not belong to this study',
      )
    }

    const answerRef = db.collection('answers').doc(answersDocId)
    const answerSnap = await answerRef.get()
    if (!answerSnap.exists) throw error('not-found', 'Answer document not found')

    const answer = answerSnap.data()
    const session = answer?.sessions?.[sessionId]
    if (!session) throw error('not-found', 'Session not found')

    assertRateLimit(uid)

    try {
      const sentimentTimeline = await runSentimentBridge({
        session: { sessionId, ...session },
        baseUrl: process.env.TRANSCRIPTION_SENTIMENT_API_BASE_URL,
      })

      await answerRef.update({
        [`sessions.${sessionId}.analysis.sentimentTimeline`]: sentimentTimeline,
      })

      return sentimentTimeline
    } catch (err) {
      throw toHttpsError(
        err,
        functions,
        'Audio sentiment analysis failed',
      )
    }
  },
})
