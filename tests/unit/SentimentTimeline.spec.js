import { mount } from '@vue/test-utils'
import SentimentTimeline from '@/ux/FocusGroup/components/analytics/SentimentTimeline.vue'
import {
  formatSessionTime,
  hasSessionAudioRecordings,
  buildSentimentChartData,
} from '@/ux/FocusGroup/utils/sentimentTimeline'

jest.mock('vue-chartjs', () => ({
  Line: {
    name: 'Line',
    props: ['data', 'options'],
    template: '<div data-testid="mock-line-chart" />',
  },
}))

jest.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key) => translations[key] ?? key,
  }),
}))

const translations = {
  'focusGroup.analytics.sentimentRunButton': 'Run Audio Sentiment Analysis',
  'focusGroup.analytics.sentimentRefreshButton': 'Re-run audio sentiment',
  'focusGroup.analytics.sentimentInitialHint':
    'Audio recordings are available.',
  'focusGroup.analytics.sentimentLoading': 'Transcribing and analyzing...',
  'focusGroup.analytics.sentimentNoAudio':
    'No audio recordings exist for this session.',
  'focusGroup.analytics.sentimentNoSegments': 'No speech segments detected.',
  'focusGroup.analytics.sentimentParticipantsFilter': 'Filter participants',
  'focusGroup.analytics.sentimentAxisTime': 'Session time (mm:ss)',
  'focusGroup.analytics.sentimentAxisPolarity': 'Sentiment polarity',
  'focusGroup.analytics.sentimentScalePos': 'POS (+1)',
  'focusGroup.analytics.sentimentScaleNeu': 'NEU (0)',
  'focusGroup.analytics.sentimentScaleNeg': 'NEG (-1)',
}

const slot = { template: '<div><slot /></div>' }

function mountSentimentTimeline(props = {}) {
  return mount(SentimentTimeline, {
    props,
    global: {
      mocks: {
        $t: (key) => translations[key] ?? key,
      },
      stubs: {
        'v-alert': { template: '<div data-testid="v-alert"><slot /></div>' },
        'v-progress-linear': { template: '<div data-testid="v-progress" />' },
        'v-icon': true,
        'v-btn': {
          props: ['disabled', 'loading'],
          emits: ['click'],
          template: '<button @click="$emit(\'click\')"><slot /></button>',
        },
        'v-chip': {
          emits: ['click'],
          template:
            '<button class="participant-chip" @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  })
}

const sampleTimeline = {
  sessionId: 'session-1',
  generatedAt: '2026-12-13T12:00:00.000Z',
  participants: [
    {
      participantId: 'p1',
      participantLabel: 'F-001',
      timeline: [
        {
          startSec: 5,
          endSec: 12,
          score: 0.9,
          label: 'POS',
          excerpt: 'Love the layout',
        },
        {
          startSec: 65,
          endSec: 72,
          score: -0.75,
          label: 'NEG',
          excerpt: 'Menu was hidden',
        },
      ],
    },
    {
      participantId: 'p2',
      participantLabel: 'F-002',
      timeline: [
        {
          startSec: 15,
          endSec: 20,
          score: 0,
          label: 'NEU',
          excerpt: 'Seems okay',
        },
      ],
    },
  ],
}

describe('sentimentTimeline utils', () => {
  it('formats session seconds as mm:ss', () => {
    expect(formatSessionTime(0)).toBe('00:00')
    expect(formatSessionTime(65)).toBe('01:05')
    expect(formatSessionTime(605)).toBe('10:05')
  })

  it('detects whether a session has eligible participant audio recordings', () => {
    expect(hasSessionAudioRecordings(null)).toBe(false)
    expect(
      hasSessionAudioRecordings({
        facilitatorId: 'fac',
        participants: { fac: { accessLevel: 0 }, p1: { accessLevel: 1 } },
        recordings: {
          fac: { 'topic-1': { url: 'https://x/fac.webm', kind: 'audio' } },
        },
      }),
    ).toBe(false)
    expect(
      hasSessionAudioRecordings({
        facilitatorId: 'fac',
        participants: { fac: { accessLevel: 0 }, p1: { accessLevel: 1 } },
        recordings: {
          p1: { 'topic-1': { url: 'https://x/p1.webm', kind: 'audio' } },
        },
      }),
    ).toBe(true)
  })

  it('filters hidden participants when building chart datasets', () => {
    const all = buildSentimentChartData(sampleTimeline)
    expect(all.datasets).toHaveLength(2)
    expect(all.datasets[0].label).toBe('F-001')

    const filtered = buildSentimentChartData(sampleTimeline, ['p1'])
    expect(filtered.datasets).toHaveLength(1)
    expect(filtered.datasets[0].label).toBe('F-002')
  })
})

describe('SentimentTimeline.vue', () => {
  it('renders empty state when no audio recordings exist', () => {
    const wrapper = mountSentimentTimeline({
      hasAudioRecordings: false,
      sentimentTimeline: null,
    })

    expect(wrapper.find('[data-testid="sentiment-empty-audio"]').exists()).toBe(
      true,
    )
    expect(wrapper.text()).toContain(
      'No audio recordings exist for this session.',
    )
    expect(wrapper.find('[data-testid="sentiment-run-btn"]').exists()).toBe(
      false,
    )
  })

  it('renders initial trigger button and emits run when clicked', async () => {
    const wrapper = mountSentimentTimeline({
      hasAudioRecordings: true,
      sentimentTimeline: null,
    })

    const btn = wrapper.get('[data-testid="sentiment-run-btn"]')
    expect(btn.text()).toContain('Run Audio Sentiment Analysis')
    await btn.trigger('click')
    expect(wrapper.emitted('run')).toHaveLength(1)
  })

  it('renders loading and error states', () => {
    const wrapper = mountSentimentTimeline({
      hasAudioRecordings: true,
      loading: true,
      error: 'Sentiment API failed',
    })

    expect(wrapper.find('[data-testid="sentiment-error"]').text()).toContain(
      'Sentiment API failed',
    )
    expect(wrapper.find('[data-testid="sentiment-loading"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-testid="mock-line-chart"]').exists()).toBe(false)
  })

  it('renders participant series, tooltip details, and toggles participant visibility', async () => {
    const wrapper = mountSentimentTimeline({
      hasAudioRecordings: true,
      sentimentTimeline: sampleTimeline,
    })

    const line = wrapper.findComponent({ name: 'Line' })
    expect(line.exists()).toBe(true)
    expect(line.props('data').datasets).toHaveLength(2)
    expect(line.props('data').datasets.map((d) => d.label)).toEqual([
      'F-001',
      'F-002',
    ])

    const options = line.props('options')
    expect(options.scales.x.ticks.callback(65)).toBe('01:05')
    const point = line.props('data').datasets[0].data[0]
    expect(options.plugins.tooltip.callbacks.title([{ raw: point }])).toBe(
      'F-001 · 00:05 – 00:12',
    )
    expect(options.plugins.tooltip.callbacks.label({ raw: point })).toBe(
      'POS (+0.90)',
    )
    expect(options.plugins.tooltip.callbacks.afterLabel({ raw: point })).toBe(
      '“Love the layout”',
    )

    const toggles = wrapper.findAll(
      '[data-testid="sentiment-participant-toggle"]',
    )
    expect(toggles).toHaveLength(2)
    await toggles[0].trigger('click')

    expect(line.props('data').datasets).toHaveLength(1)
    expect(line.props('data').datasets[0].label).toBe('F-002')
  })
})
