<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { useMobileDetect } from '@/composables/useMobileDetect'
import { useMorse, readSignal, setFilter } from '@/composables/useMorse'
import { FILTER_WIDE, FILTER_WIDTHS } from '@/audio/receiver'
import { FULL_SCALE_S, MAX_POWER_WATTS, MIN_POWER_WATTS } from '@/audio/signal'

const settings = useSettingsStore()
const { isMobile } = useMobileDetect()
const { volume, isMuted, setVolume, toggleMute } = useMorse()

// On phones the controls fold away, leaving the meter and a one-line summary
const expanded = ref(false)
const showControls = computed(() => !isMobile.value || expanded.value)

const isWide = computed(() => settings.filterWidth === FILTER_WIDE)
function filterLabel(width: number): string {
    return width === FILTER_WIDE ? 'Wide' : String(width)
}
const summary = computed(() =>
    `${settings.powerWatts} W · ${filterLabel(settings.filterWidth)}${isWide.value ? '' : ' Hz'} · ${settings.wpm} WPM`
)

function sliderValue(event: Event): number {
    return parseFloat((event.target as HTMLInputElement).value)
}

// ── S-meter ───────────────────────────────────────────────────────────────────

const FALL_PER_SECOND = 12  // S-units; quick to rise, slower to fall
const PEAK_HOLD_MS    = 2500

const level = ref(0)
const peak  = ref(0)
let peakAt = 0
let lastTick = 0
let frame = 0

function tick(now: number): void {
    const signal = readSignal()
    const fallen = level.value - FALL_PER_SECOND * (now - lastTick) / 1000
    level.value = Math.max(signal, fallen, 0)
    lastTick = now
    // The highest reading stays up long enough to choose an RST from
    if (signal >= peak.value || now - peakAt > PEAK_HOLD_MS) {
        peak.value = signal
        peakAt = now
    }
    frame = requestAnimationFrame(tick)
}

const peakS = computed(() => Math.round(peak.value))
const peakLabel = computed(() => peakS.value > FULL_SCALE_S ? `S${FULL_SCALE_S}+` : `S${peakS.value}`)

onMounted(() => {
    lastTick = performance.now()
    frame = requestAnimationFrame(tick)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <section class="radio" aria-label="Radio" data-tutorial="radio-panel">
    <div class="meter-row">
      <div
        class="meter"
        role="meter"
        aria-label="Signal strength"
        aria-valuemin="0"
        :aria-valuemax="FULL_SCALE_S"
        :aria-valuenow="Math.min(peakS, FULL_SCALE_S)"
        :aria-valuetext="peakLabel"
      >
        <span
          v-for="s in FULL_SCALE_S"
          :key="s"
          class="meter-seg"
          :class="{ lit: level >= s - 0.5, peak: peakS === s, strong: s === FULL_SCALE_S }"
        >{{ s }}</span>
      </div>
      <span class="meter-value">{{ peakLabel }}</span>
      <button
        v-if="isMobile"
        class="expand-btn"
        :aria-expanded="expanded"
        aria-controls="radio-controls"
        @click="expanded = !expanded"
      >{{ summary }} {{ expanded ? '▴' : '▾' }}</button>
    </div>

    <div v-if="showControls" id="radio-controls" class="controls">
      <label class="control" title="Less power means fewer hunters hear you, and weaker reports back">
        <span class="control-label">Power <b>{{ settings.powerWatts }} W</b></span>
        <input
          type="range" :min="MIN_POWER_WATTS" :max="MAX_POWER_WATTS" step="5"
          :value="settings.powerWatts"
          @input="settings.setPowerWatts(sliderValue($event))"
        />
      </label>

      <div class="control" title="Narrower filters cut noise and other hunters">
        <span class="control-label">Filter <b>{{ isWide ? 'Wide' : `${settings.filterWidth} Hz` }}</b></span>
        <div class="segments" role="group" aria-label="Filter width">
          <button
            v-for="width in FILTER_WIDTHS"
            :key="width"
            :class="{ active: settings.filterWidth === width }"
            :aria-pressed="settings.filterWidth === width"
            @click="setFilter({ width })"
          >{{ filterLabel(width) }}</button>
        </div>
      </div>

      <label
        class="control"
        :class="{ 'control--off': isWide }"
        :title="isWide ? 'Pick a narrower filter to use this' : 'Slide onto the pitch of the hunter you want to hear'"
      >
        <span class="control-label">Filter pitch <b>{{ settings.filterCenter }} Hz</b></span>
        <input
          type="range" min="400" max="800" step="10"
          :value="settings.filterCenter"
          :disabled="isWide"
          data-testid="filter-center"
          @input="setFilter({ center: sliderValue($event) })"
        />
      </label>

      <label class="control">
        <span class="control-label">Keyer speed <b>{{ settings.wpm }} WPM</b></span>
        <input
          type="range" min="5" max="40" step="1"
          :value="settings.wpm"
          @input="settings.setWpm(sliderValue($event))"
        />
      </label>

      <label class="control">
        <span class="control-label">Sidetone <b>{{ settings.frequency }} Hz</b></span>
        <input
          type="range" min="400" max="800" step="10"
          :value="settings.frequency"
          @input="settings.setFrequency(sliderValue($event))"
        />
      </label>

      <div class="control" data-tutorial="volume-control">
        <span class="control-label">Volume <b>{{ isMuted ? 'Muted' : `${Math.round(volume * 100)}%` }}</b></span>
        <div class="volume-row">
          <button class="mute-button" @click="toggleMute" :title="isMuted ? 'Unmute' : 'Mute'">
            {{ isMuted ? '🔇' : '🔊' }}
          </button>
          <input
            type="range" min="0" max="1" step="0.01" aria-label="Volume"
            :value="volume"
            @input="setVolume(sliderValue($event))"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.radio {
  width: 80%;
  box-sizing: border-box;
  margin-bottom: 12px;
  padding: 12px 14px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
}

.meter-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.meter {
  display: flex;
  flex: 1;
  gap: 3px;
}

.meter-seg {
  flex: 1;
  padding: 2px 0;
  border-radius: 3px;
  border-bottom: 2px solid transparent;
  background: var(--bg-page);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  text-align: center;
}

.meter-seg.lit    { background: var(--btn-success); color: #fff; }
.meter-seg.strong.lit { background: var(--accent); }
.meter-seg.peak   { border-bottom-color: var(--text-primary); }

.meter-value {
  width: 3ch;
  font-family: var(--font-mono);
  font-weight: 700;
  color: var(--text-primary);
}

.controls {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px 18px;
  margin-top: 12px;
}

.control {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.control--off { opacity: 0.45; }

.control-label {
  display: flex;
  justify-content: space-between;
  font-size: 0.72rem;
  color: var(--text-secondary);
  white-space: nowrap;
}

.control-label b {
  font-family: var(--font-mono);
  color: var(--text-primary);
}

.control input[type="range"] {
  width: 100%;
  min-width: 0;
  margin: 0;
  height: 22px;
  cursor: pointer;
  accent-color: var(--accent);
}

.control--off input[type="range"] { cursor: not-allowed; }

.segments {
  display: flex;
  height: 22px;
  border: 1px solid var(--border-default);
  border-radius: 5px;
  overflow: hidden;
}

.segments button {
  flex: 1;
  padding: 0;
  border: none;
  border-right: 1px solid var(--border-default);
  background: var(--bg-input);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  cursor: pointer;
}

.segments button:last-child { border-right: none; }
.segments button.active     { background: var(--accent); color: #fff; }

.volume-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mute-button {
  padding: 0;
  background: none;
  border: none;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

@media (max-width: 768px) {
  .radio {
    width: 95%;
    padding: 8px 10px;
    margin-bottom: 8px;
  }

  .meter-row { flex-wrap: wrap; gap: 6px 10px; }

  .expand-btn {
    flex: 1 1 100%;
    padding: 6px;
    background: none;
    border: none;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.78rem;
    cursor: pointer;
  }

  .controls {
    grid-template-columns: repeat(2, 1fr);
    margin-top: 6px;
  }

  .control input[type="range"],
  .segments { height: 32px; }
}
</style>
