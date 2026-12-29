<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
    isPotaReference,
    lookupParkByRef,
    searchParks,
    type ParkEntry,
} from '@/composables/usePotaParks'
import type { Activation } from '@/types/activation'

const props = defineProps<{ activation: Activation }>()

const emit = defineEmits<{
    save: [fields: { parkReference: string; parkName: string; parkState: string; callsign: string }]
    cancel: []
}>()

const parkQuery    = ref('')
const parkState    = ref('')
const callsign     = ref('')
const results      = ref<ParkEntry[]>([])
const selectedPark = ref<ParkEntry | null>(null)

function parkLabel(park: ParkEntry): string {
    return `${park.reference} — ${park.name}`
}

watch(() => props.activation, (act) => {
    // Start with the current park selected so saving other fields keeps it
    selectedPark.value = act.parkReference
        ? { reference: act.parkReference, name: act.parkName, states: act.parkState ? [act.parkState] : [] }
        : null
    parkQuery.value = selectedPark.value ? parkLabel(selectedPark.value) : act.parkName
    parkState.value = act.parkState ?? ''
    callsign.value  = act.callsign
    results.value = []
}, { immediate: true })

let debounceTimer: ReturnType<typeof setTimeout> | null = null

watch(parkQuery, (val) => {
    if (selectedPark.value && val === parkLabel(selectedPark.value)) return
    selectedPark.value = null
    results.value = []
    if (!val.trim()) return

    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => runSearch(val.trim()), 400)
})

function runSearch(query: string) {
    if (isPotaReference(query)) {
        const single = lookupParkByRef(query)
        results.value = single ? [single] : []
    } else {
        results.value = searchParks(query)
    }
}

function selectPark(park: ParkEntry) {
    selectedPark.value = park
    parkQuery.value = parkLabel(park)
    parkState.value = park.states[0] ?? ''
    results.value = []
}

const canSave = computed(() => parkQuery.value.trim().length > 0 && callsign.value.trim().length > 0)

function handleSave() {
    if (!canSave.value) return
    emit('save', {
        parkReference: selectedPark.value?.reference ?? '',
        parkName:      selectedPark.value?.name ?? parkQuery.value.trim(),
        parkState:     parkState.value.trim().toUpperCase().slice(0, 2),
        callsign:      callsign.value.trim().toUpperCase(),
    })
}
</script>

<template>
  <div class="overlay">
    <div class="dialog">
      <h2 class="dialog-title">Edit Activation</h2>

      <div class="field">
        <label class="field-label">Park Reference or Name</label>
        <div class="search-wrapper">
          <input
            v-model="parkQuery"
            class="field-input"
            type="text"
            placeholder="US-1234 or Park Name…"
            autocomplete="off"
            spellcheck="false"
          />
          <ul v-if="results.length" class="results-list">
            <li
              v-for="park in results"
              :key="park.reference"
              class="result-item"
              @click="selectPark(park)"
            >
              <span class="result-ref">{{ park.reference }}</span>
              <span class="result-name">{{ park.name }}<span v-if="park.states.length" class="result-loc">, {{ park.states.join('/') }}</span></span>
            </li>
          </ul>
          <div v-else-if="parkQuery && results.length === 0 && !selectedPark" class="search-hint muted">
            No parks found — your text will be used as the park name
          </div>
        </div>
      </div>

      <div class="field">
        <label class="field-label">Your Callsign</label>
        <input
          v-model="callsign"
          class="field-input"
          type="text"
          placeholder="N0CALL"
          autocomplete="off"
          spellcheck="false"
          @input="callsign = callsign.toUpperCase()"
        />
      </div>

      <div class="field">
        <label class="field-label">Park State <span class="field-optional">(2-letter code)</span></label>
        <input
          v-model="parkState"
          class="field-input field-input--narrow"
          type="text"
          placeholder="OH"
          autocomplete="off"
          spellcheck="false"
          maxlength="2"
          @input="parkState = parkState.toUpperCase()"
        />
      </div>

      <div class="dialog-actions">
        <button class="btn-cancel" @click="emit('cancel')">Cancel</button>
        <button class="btn-save" :disabled="!canSave" @click="handleSave">
          Save Changes
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}

.dialog {
  background: var(--bg-surface);
  border-radius: 10px;
  padding: 32px 36px 28px;
  width: 420px;
  max-width: 90vw;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
}

.dialog-title {
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0 0 24px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.field {
  margin-bottom: 18px;
}

.field-label {
  display: block;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.07em;
  margin-bottom: 6px;
}

.field-optional {
  font-weight: 400;
  color: var(--text-faint);
  text-transform: none;
  letter-spacing: 0;
  font-size: 0.7rem;
}

.search-wrapper {
  position: relative;
}

.field-input {
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 0.95rem;
  font-family: monospace;
  box-sizing: border-box;
  transition: border-color 0.15s, box-shadow 0.15s;
  background: var(--bg-input);
  color: var(--text-primary);
}

.field-input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--bg-surface);
  box-shadow: 0 0 0 2px var(--accent-shadow);
}

.field-input--narrow {
  width: 120px;
}

.results-list {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0,0,0,0.15);
  list-style: none;
  margin: 0;
  padding: 4px 0;
  z-index: 10;
  max-height: 220px;
  overflow-y: auto;
}

.result-item {
  display: flex;
  flex-direction: column;
  padding: 8px 12px;
  cursor: pointer;
  transition: background 0.1s;
}

.result-item:hover {
  background: var(--accent-light);
}

.result-ref {
  font-family: monospace;
  font-weight: 600;
  font-size: 0.85rem;
  color: var(--accent-text);
}

.result-name {
  font-size: 0.88rem;
  color: var(--text-secondary);
}

.result-loc {
  color: var(--text-muted);
}

.search-hint {
  font-size: 0.78rem;
  color: var(--accent-text);
  margin-top: 4px;
}

.search-hint.muted {
  color: var(--text-muted);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 28px;
}

.btn-cancel {
  padding: 8px 18px;
  background: none;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  font-size: 0.9rem;
  cursor: pointer;
  color: var(--text-secondary);
  transition: background 0.15s;
}

.btn-cancel:hover {
  background: var(--bg-surface-alt);
}

.btn-save {
  padding: 8px 22px;
  background: var(--accent);
  color: #fff;
  border: none;
  border-radius: 5px;
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s;
}

.btn-save:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-save:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
