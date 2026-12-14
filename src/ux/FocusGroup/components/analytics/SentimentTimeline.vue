<template>
  <div class="sentiment-timeline">
    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      density="comfortable"
      class="mb-4"
      data-testid="sentiment-error"
    >
      {{ error }}
    </v-alert>

    <div
      v-if="loading"
      class="py-6 text-center"
      data-testid="sentiment-loading"
    >
      <v-progress-linear indeterminate color="primary" class="mb-3" rounded />
      <p class="text-body-2 text-medium-emphasis mb-0">
        {{ $t('focusGroup.analytics.sentimentLoading') }}
      </p>
    </div>

    <div
      v-else-if="!hasAudioRecordings && !participants.length"
      class="text-center py-6 text-medium-emphasis"
      data-testid="sentiment-empty-audio"
    >
      <v-icon icon="mdi-microphone-off" size="36" class="mb-2" />
      <p class="text-body-2 mb-0">
        {{ $t('focusGroup.analytics.sentimentNoAudio') }}
      </p>
    </div>

    <div
      v-else-if="!sentimentTimeline"
      class="d-flex flex-column flex-sm-row align-sm-center justify-space-between ga-3 py-2"
      data-testid="sentiment-initial"
    >
      <p class="text-body-2 text-medium-emphasis mb-0">
        {{ $t('focusGroup.analytics.sentimentInitialHint') }}
      </p>
      <v-btn
        color="primary"
        variant="tonal"
        prepend-icon="mdi-waveform"
        class="text-none flex-shrink-0"
        data-testid="sentiment-run-btn"
        @click="$emit('run')"
      >
        {{ $t('focusGroup.analytics.sentimentRunButton') }}
      </v-btn>
    </div>

    <div
      v-else-if="!hasSegments"
      class="d-flex flex-column flex-sm-row align-sm-center justify-space-between ga-3 py-2"
      data-testid="sentiment-no-segments"
    >
      <p class="text-body-2 text-medium-emphasis mb-0">
        {{ $t('focusGroup.analytics.sentimentNoSegments') }}
      </p>
      <v-btn
        v-if="hasAudioRecordings"
        color="primary"
        variant="text"
        prepend-icon="mdi-refresh"
        class="text-none flex-shrink-0"
        data-testid="sentiment-run-btn"
        @click="$emit('run')"
      >
        {{ $t('focusGroup.analytics.sentimentRefreshButton') }}
      </v-btn>
    </div>

    <div v-else data-testid="sentiment-chart-container">
      <div
        class="d-flex flex-wrap align-center justify-space-between ga-3 mb-4"
      >
        <div
          class="d-flex flex-wrap align-center ga-2"
          role="group"
          :aria-label="$t('focusGroup.analytics.sentimentParticipantsFilter')"
        >
          <v-chip
            v-for="participant in participantSeries"
            :key="participant.participantId"
            :variant="participant.visible ? 'flat' : 'outlined'"
            :color="participant.visible ? undefined : 'grey'"
            size="small"
            class="text-none sentiment-timeline__chip"
            :style="
              participant.visible
                ? { backgroundColor: participant.color, color: '#FFFFFF' }
                : {}
            "
            :aria-pressed="String(participant.visible)"
            data-testid="sentiment-participant-toggle"
            @click="toggleParticipant(participant.participantId)"
          >
            <span
              class="sentiment-timeline__swatch mr-2"
              :style="{
                backgroundColor: participant.visible
                  ? '#FFFFFF'
                  : participant.color,
              }"
            />
            {{ participant.label }}
          </v-chip>
        </div>

        <v-btn
          v-if="hasAudioRecordings"
          color="primary"
          variant="text"
          size="small"
          prepend-icon="mdi-refresh"
          class="text-none"
          data-testid="sentiment-refresh-btn"
          @click="$emit('run')"
        >
          {{ $t('focusGroup.analytics.sentimentRefreshButton') }}
        </v-btn>
      </div>

      <div class="sentiment-timeline__chart">
        <Line :data="chartData" :options="chartOptions" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Line } from 'vue-chartjs'
import {
  Chart as ChartJS,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from 'chart.js'
import {
  PARTICIPANT_SERIES_COLORS,
  buildSentimentChartData,
  formatSessionTime,
} from '@/ux/FocusGroup/utils/sentimentTimeline'

ChartJS.register(LinearScale, PointElement, LineElement, Title, Tooltip, Legend)

const props = defineProps({
  sentimentTimeline: { type: Object, default: null },
  hasAudioRecordings: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
})

defineEmits(['run'])

const { t } = useI18n()
const hiddenParticipantIds = ref(new Set())

watch(
  () => props.sentimentTimeline?.sessionId,
  () => {
    hiddenParticipantIds.value = new Set()
  },
)

const participants = computed(() =>
  Array.isArray(props.sentimentTimeline?.participants)
    ? props.sentimentTimeline.participants
    : [],
)

const hasSegments = computed(() =>
  participants.value.some(
    (participant) =>
      Array.isArray(participant?.timeline) && participant.timeline.length > 0,
  ),
)

const participantSeries = computed(() =>
  participants.value.map((participant, index) => {
    const participantId = participant?.participantId ?? `participant-${index}`
    return {
      participantId,
      label: participant?.participantLabel || participantId,
      color:
        PARTICIPANT_SERIES_COLORS[index % PARTICIPANT_SERIES_COLORS.length],
      visible: !hiddenParticipantIds.value.has(participantId),
    }
  }),
)

const toggleParticipant = (participantId) => {
  const next = new Set(hiddenParticipantIds.value)
  if (next.has(participantId)) {
    next.delete(participantId)
  } else {
    next.add(participantId)
  }
  hiddenParticipantIds.value = next
}

const chartData = computed(() =>
  buildSentimentChartData(props.sentimentTimeline, hiddenParticipantIds.value),
)

const chartOptions = computed(() => ({
  responsive: true,
  maintainAspectRatio: false,
  interaction: {
    mode: 'nearest',
    intersect: true,
  },
  scales: {
    x: {
      type: 'linear',
      min: 0,
      title: {
        display: true,
        text: t('focusGroup.analytics.sentimentAxisTime'),
      },
      ticks: {
        callback: (value) => formatSessionTime(value),
      },
    },
    y: {
      type: 'linear',
      min: -1,
      max: 1,
      title: {
        display: true,
        text: t('focusGroup.analytics.sentimentAxisPolarity'),
      },
      ticks: {
        stepSize: 0.5,
        callback: (value) => {
          if (value === 1) return t('focusGroup.analytics.sentimentScalePos')
          if (value === 0) return t('focusGroup.analytics.sentimentScaleNeu')
          if (value === -1) return t('focusGroup.analytics.sentimentScaleNeg')
          return value
        },
      },
    },
  },
  plugins: {
    legend: {
      display: false,
    },
    tooltip: {
      callbacks: {
        title: (items) => {
          const raw = items?.[0]?.raw
          const seg = raw?.segment
          if (!seg) return ''
          const range = `${formatSessionTime(seg.startSec)} – ${formatSessionTime(seg.endSec)}`
          return `${raw.participantLabel} · ${range}`
        },
        label: (item) => {
          const seg = item?.raw?.segment
          if (!seg) return ''
          const score = Number(seg.score ?? 0)
          const signed = `${score > 0 ? '+' : ''}${score.toFixed(2)}`
          return `${seg.label} (${signed})`
        },
        afterLabel: (item) => {
          const excerpt = item?.raw?.segment?.excerpt?.trim()
          return excerpt ? `“${excerpt}”` : ''
        },
      },
    },
  },
}))
</script>

<style scoped>
.sentiment-timeline__chart {
  height: 320px;
  position: relative;
}

.sentiment-timeline__chip {
  cursor: pointer;
}

.sentiment-timeline__swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
</style>
