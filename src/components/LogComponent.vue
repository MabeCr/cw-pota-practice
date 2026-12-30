<script lang="ts" setup>
import { ref, nextTick, watch, useTemplateRef, computed } from 'vue'
import { useQsoUtils } from '../composables/useQsoUtils'
import type { QSO, QsoValidationMode } from '../types/activation'
import { useTutorialStore, T } from '@/stores/tutorialStore'

const props = defineProps<{ qsoList: QSO[]; readonly?: boolean; validationMode?: QsoValidationMode }>()
const emit  = defineEmits<{
  'add-qso':    [qso: QSO]
  'update-qso': [index: number, qso: QSO]
  'delete-qso': [index: number]
}>()

const tableContainer   = useTemplateRef<HTMLDivElement>('tableContainer')
const theirCallInput   = useTemplateRef<HTMLInputElement>('theirCallInput')
const sentRSTInput     = useTemplateRef<HTMLInputElement>('sentRSTInput')
const receivedRSTInput = useTemplateRef<HTMLInputElement>('receivedRSTInput')
const theirStateInput  = useTemplateRef<HTMLInputElement>('theirStateInput')
const theirParkInput   = useTemplateRef<HTMLInputElement>('theirParkInput')

const showValidation = computed(() => !!props.validationMode && props.validationMode !== 'none')
const colCount = computed(() => showValidation.value ? 7 : 6)

const uniqueContactCount = computed(() => new Set(props.qsoList.map(q => q.theirCall)).size)
const isActivated = computed(() => uniqueContactCount.value >= 10)

const isP2P        = ref(false)
const editingIndex = ref<number | null>(null)
const isEditing    = computed(() => editingIndex.value !== null)
const newQSO       = ref<QSO>({ date: '', theirCall: '', sentRST: '', receivedRST: '', theirState: '' })

const tutorial = useTutorialStore()

// During tutorial log steps, the Log button stays disabled until the exact
// required callsign (and state for LOG_QSO) is entered.
const tutorialLogDisabled = computed(() => {
    if (!tutorial.isActive) return false
    const step = tutorial.currentStep
    if (step === T.LOG_QSO) {
        return newQSO.value.theirCall.toUpperCase() !== 'N9MET' ||
               newQSO.value.theirState.toUpperCase() !== 'OH'
    }
    if (step === T.LOG_TENTH) {
        return newQSO.value.theirCall.toUpperCase() !== 'KM4BE'
    }
    return false
})

const theirCallError   = computed(() => newQSO.value.theirCall.length   > 0 && !useQsoUtils().validateCall(newQSO.value.theirCall.toUpperCase()))
const sentRstError     = computed(() => newQSO.value.sentRST.length     > 0 && !useQsoUtils().validateRST(newQSO.value.sentRST))
const receivedRstError = computed(() => newQSO.value.receivedRST.length > 0 && !useQsoUtils().validateRST(newQSO.value.receivedRST))
const stateError       = computed(() => newQSO.value.theirState.length  > 0 && !useQsoUtils().validateState(newQSO.value.theirState))

function toggleP2P() {
  isP2P.value = !isP2P.value
  if (!isP2P.value) newQSO.value.theirPark = ''
}

// Shared validation — returns a clean QSO or null
function buildQso(): QSO | null {
  const call        = newQSO.value.theirCall.toUpperCase().replace(/\s+/g, '')
  const sentRST     = newQSO.value.sentRST.toUpperCase().replace(/\s+/g, '')
  const receivedRST = newQSO.value.receivedRST.toUpperCase().replace(/\s+/g, '')
  const state       = newQSO.value.theirState.toUpperCase().replace(/\s+/g, '')
  const park        = isP2P.value ? (newQSO.value.theirPark ?? '').toUpperCase().replace(/\s+/g, '') : ''

  if (!useQsoUtils().validateCall(call))    return null
  if (!useQsoUtils().validateRST(sentRST))  return null
  if (!useQsoUtils().validateRST(receivedRST)) return null
  if (!useQsoUtils().validateState(state))  return null
  if (isP2P.value && !park)                return null

  return { date: newQSO.value.date || '', theirCall: call, sentRST, receivedRST, theirState: state, theirPark: park || '' }
}

function resetForm() {
  newQSO.value = { date: '', theirCall: '', sentRST: '', receivedRST: '', theirState: '' }
  isP2P.value = false
  editingIndex.value = null
}

function addQSO() {
  if (props.readonly || tutorialLogDisabled.value) return
  const qso = buildQso()
  if (!qso) return
  qso.date = new Date().toLocaleTimeString('en-US', {
    timeZone: 'UTC', hour12: false, hour: '2-digit', minute: '2-digit',
  }) + 'z'
  emit('add-qso', qso)
  resetForm()
  theirCallInput.value?.focus()
}

function startEdit(index: number) {
  if (props.readonly) return
  editingIndex.value = index
  const qso = props.qsoList[index]!
  newQSO.value = { ...qso }
  isP2P.value = !!qso.theirPark
  nextTick(() => theirCallInput.value?.focus())
}

function saveEdit() {
  if (editingIndex.value === null) return
  const qso = buildQso()
  if (!qso) return
  qso.date = newQSO.value.date
  emit('update-qso', editingIndex.value, qso)
  resetForm()
}

function cancelEdit() {
  resetForm()
}

function deleteQso(index: number) {
  if (props.readonly) return
  if (!confirm('Remove this contact from the log?')) return
  if (editingIndex.value === index) resetForm()
  else if (editingIndex.value !== null && editingIndex.value > index) editingIndex.value--
  emit('delete-qso', index)
}

// Enter key handlers — submit goes to the right action depending on mode
function submitForm() {
  if (isEditing.value) saveEdit()
  else addQSO()
}

function onStateEnter() {
  if (isP2P.value) theirParkInput.value?.focus()
  else submitForm()
}

function onRstKeydown(event: KeyboardEvent, field: 'sentRST' | 'receivedRST', next: HTMLInputElement | null) {
  if (event.key !== 'Enter') return
  if (!newQSO.value[field]) {
    event.preventDefault()
    newQSO.value[field] = '599'
    next?.focus()
  } else {
    submitForm()
  }
}

watch(() => props.qsoList.length, async () => {
  await nextTick()
  if (tableContainer.value) tableContainer.value.scrollTop = tableContainer.value.scrollHeight
})
</script>

<template>
  <div class="log-container" data-tutorial="log-container">

    <div class="log-header">
      <h2 class="log-title">QSO Log</h2>
      <div class="activation-badge" :class="{ activated: isActivated }" data-tutorial="activation-badge">
        <span v-if="!isActivated">{{ uniqueContactCount }}&thinsp;/&thinsp;10</span>
        <span v-else>✓ Activated</span>
      </div>
    </div>

    <div class="table-wrapper" ref="tableContainer" data-tutorial="log-table">
      <table class="qso-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Callsign</th>
            <th>Sent RST</th>
            <th>Rcvd RST</th>
            <th>Location</th>
            <th v-if="showValidation" class="center">Correct</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(qso, index) in qsoList"
            :key="index"
            :class="{ 'row-editing': editingIndex === index, 'row-clickable': !readonly }"
            @click="startEdit(index)"
          >
            <td class="mono">{{ qso.date }}</td>
            <td class="mono">{{ qso.theirCall }}</td>
            <td class="mono">{{ qso.sentRST }}</td>
            <td class="mono">{{ qso.receivedRST }}</td>
            <td class="mono exch-cell">
              {{ qso.theirState }}<template v-if="qso.theirPark"><span class="exch-sep">·</span>{{ qso.theirPark }}<span class="p2p-badge">P2P</span></template>
            </td>
            <td v-if="showValidation" class="correct-cell">
              <span v-if="qso.correct === null"  class="correct-pending" title="Revealed when activation ends">?</span>
              <span v-else-if="qso.correct === true"  class="correct-yes">✓</span>
              <span v-else-if="qso.correct === false" class="correct-no" :title="qso.mistakes?.length ? `Check: ${qso.mistakes.join(', ')}` : undefined">✗</span>
            </td>
            <td class="action-cell">
              <button
                v-if="!readonly"
                class="delete-row-btn"
                @click.stop="deleteQso(index)"
                title="Delete contact"
              >✕</button>
            </td>
          </tr>
          <tr v-if="qsoList.length === 0" class="empty-row">
            <td :colspan="colCount">No contacts logged yet.</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="input-row" :class="{ 'input-row--disabled': readonly }" data-tutorial="log-form">
      <div class="input-field">
        <label for="callsign">Callsign</label>
        <input
          id="callsign"
          ref="theirCallInput"
          v-model="newQSO.theirCall"
          type="text"
          autocomplete="off" spellcheck="false" autocorrect="off"
          @input="newQSO.theirCall = newQSO.theirCall.toUpperCase()"
          :class="{ error: theirCallError }"
          @keydown.enter="submitForm"
          :disabled="readonly"
        />
      </div>

      <div class="input-field input-field--fixed">
        <label for="sentRST">Sent RST</label>
        <input
          id="sentRST"
          ref="sentRSTInput"
          v-model="newQSO.sentRST"
          type="text"
          autocomplete="off" spellcheck="false"
          :class="{ error: sentRstError }"
          @keydown="onRstKeydown($event, 'sentRST', receivedRSTInput)"
          :disabled="readonly"
        />
      </div>

      <div class="input-field input-field--fixed">
        <label for="receivedRST">Rcvd RST</label>
        <input
          id="receivedRST"
          ref="receivedRSTInput"
          v-model="newQSO.receivedRST"
          type="text"
          autocomplete="off" spellcheck="false"
          :class="{ error: receivedRstError }"
          @keydown="onRstKeydown($event, 'receivedRST', theirStateInput)"
          :disabled="readonly"
        />
      </div>

      <div class="input-field input-field--fixed">
        <label for="theirState">State</label>
        <input
          id="theirState"
          ref="theirStateInput"
          v-model="newQSO.theirState"
          type="text"
          autocomplete="off" spellcheck="false"
          @input="newQSO.theirState = newQSO.theirState.toUpperCase()"
          :class="{ error: stateError }"
          @keydown.enter="onStateEnter"
          :disabled="readonly"
        />
      </div>

      <div class="input-field input-field--p2p">
        <label>&nbsp;</label>
        <button class="p2p-toggle" :class="{ active: isP2P }" @click.prevent="toggleP2P" tabindex="-1" :disabled="readonly">P2P</button>
      </div>

      <div v-if="isP2P" class="input-field input-field--narrow">
        <label for="theirPark">Park Ref</label>
        <input
          id="theirPark"
          ref="theirParkInput"
          v-model="newQSO.theirPark"
          type="text"
          placeholder="K1995"
          autocomplete="off" spellcheck="false"
          @input="newQSO.theirPark = (newQSO.theirPark ?? '').toUpperCase()"
          @keydown.enter="submitForm"
          :disabled="readonly"
        />
      </div>

      <div class="input-field input-field--btn">
        <label>&nbsp;</label>
        <div v-if="isEditing" class="edit-actions">
          <button class="cancel-button" @click="cancelEdit">Cancel</button>
          <button class="update-button" @click="saveEdit">Update</button>
        </div>
        <button v-else class="add-button" @click="addQSO" :disabled="readonly || tutorialLogDisabled">Log</button>
      </div>
    </div>

  </div>
</template>

<style scoped>
.log-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 20px 24px 16px;
  box-sizing: border-box;
  background: var(--bg-surface);
}

.log-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  flex-shrink: 0;
}

.log-title {
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.activation-badge {
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 0.82rem;
  font-weight: 600;
  background: var(--badge-ended-bg);
  color: var(--badge-ended-text);
  letter-spacing: 0.03em;
  transition: background-color 0.3s, color 0.3s;
}

.activation-badge.activated {
  background: var(--badge-success-bg);
  color: var(--badge-success-text);
}

.table-wrapper {
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  margin-bottom: 14px;
}

.qso-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88rem;
}

.qso-table thead {
  position: sticky;
  top: 0;
  z-index: 1;
}

.qso-table th {
  background: var(--bg-surface-alt);
  color: var(--text-muted);
  font-size: 0.72rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  padding: 8px 12px;
  text-align: left;
  border-bottom: 1px solid var(--border-strong);
}

.qso-table td {
  padding: 7px 12px;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-subtle);
}

.qso-table tbody tr:last-child td {
  border-bottom: none;
}

.qso-table tbody tr:nth-child(even) td {
  background: var(--bg-surface-alt);
}

.row-clickable {
  cursor: pointer;
}

.row-clickable:hover td {
  background: var(--accent-light);
}

.row-editing td {
  background: var(--accent-light) !important;
}

.row-editing td:first-child {
  box-shadow: inset 3px 0 0 var(--accent);
}

.action-cell {
  width: 32px;
  padding: 4px 8px;
  text-align: right;
}

.delete-row-btn {
  visibility: hidden;
  padding: 2px 6px;
  background: none;
  border: 1px solid transparent;
  border-radius: 4px;
  font-size: 0.7rem;
  color: var(--text-faint);
  cursor: pointer;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
  line-height: 1;
}

tr:hover .delete-row-btn {
  visibility: visible;
}

.delete-row-btn:hover {
  background: var(--badge-error-bg);
  color: var(--badge-error-text);
  border-color: var(--badge-error-text);
}

.mono {
  font-family: monospace;
  letter-spacing: 0.04em;
}

.empty-row td {
  text-align: center;
  color: var(--text-muted);
  font-style: italic;
  padding: 24px 0;
}

.input-row {
  display: flex;
  gap: 8px;
  align-items: flex-end;
  flex-shrink: 0;
}

.input-row--disabled {
  opacity: 0.5;
  pointer-events: none;
}

.input-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 2;
}

.input-field--narrow { flex: 1; }
.input-field--fixed  { flex: 0 0 72px; }
.input-field--p2p    { flex: 0 0 auto; }
.input-field--btn    { flex: 0 0 auto; }

.input-field label {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.07em;
}

.input-field input {
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--border-default);
  border-radius: 5px;
  font-size: 0.9rem;
  font-family: monospace;
  box-sizing: border-box;
  transition: border-color 0.15s, box-shadow 0.15s;
  background: var(--bg-input);
  color: var(--text-primary);
}

.input-field input:focus {
  outline: none;
  border-color: var(--accent);
  background: var(--bg-surface);
  box-shadow: 0 0 0 2px var(--accent-shadow);
}

.input-field input.error {
  border-color: #e53e3e;
  box-shadow: 0 0 0 2px rgba(229, 62, 62, 0.15);
}

.edit-actions {
  display: flex;
  gap: 6px;
}

.add-button,
.update-button {
  padding: 7px 18px;
  color: #fff;
  border: none;
  border-radius: 5px;
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s;
  white-space: nowrap;
}

.add-button    { background: var(--accent); }
.add-button:hover:not(:disabled) { background: var(--accent-hover); }

.update-button { background: var(--btn-success); }
.update-button:hover { background: var(--btn-success-hover); }

.cancel-button {
  padding: 7px 12px;
  background: none;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  font-size: 0.9rem;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.12s;
  white-space: nowrap;
}

.cancel-button:hover { background: var(--bg-surface-alt); }

.p2p-toggle {
  width: 100%;
  padding: 7px 9px;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  border: 1px solid var(--border-default);
  border-radius: 5px;
  background: var(--bg-input);
  color: var(--text-faint);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.p2p-toggle.active {
  background: var(--accent-light-2);
  color: var(--accent-dark);
  border-color: var(--accent);
}

.p2p-toggle:hover:not(.active) {
  border-color: var(--border-strong);
  color: var(--text-muted);
}

.exch-cell { white-space: nowrap; }

.correct-cell {
  text-align: center;
  width: 60px;
  padding: 4px 8px;
}

.correct-yes,
.correct-no,
.correct-pending {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  font-size: 0.78rem;
  font-weight: 700;
  line-height: 1;
}

.correct-yes     { background: var(--badge-success-bg); color: var(--badge-success-text); }
.correct-no      { background: var(--badge-error-bg);   color: var(--badge-error-text); }
.correct-pending { background: var(--badge-ended-bg);   color: var(--text-muted); font-style: italic; }

.qso-table th.center { text-align: center; }

.exch-sep {
  margin: 0 5px;
  color: var(--text-faint);
  font-weight: 400;
}

.p2p-badge {
  margin-left: 5px;
  padding: 1px 5px;
  font-size: 0.65rem;
  font-weight: 700;
  letter-spacing: 0.05em;
  background: var(--badge-active-bg);
  color: var(--badge-active-text);
  border-radius: 4px;
  vertical-align: middle;
}

/* ── Mobile layout ───────────────────────────────────────────────── */

@media (max-width: 768px) {
  .log-container {
    padding: 12px 10px 10px;
  }

  .log-header {
    margin-bottom: 10px;
  }

  /* Table scrolls horizontally so columns aren't crushed */
  .table-wrapper {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    margin-bottom: 10px;
  }

  .qso-table {
    min-width: 400px;
  }

  /* Delete button always visible — no hover on touch */
  .delete-row-btn {
    visibility: visible;
  }

  /* Wrap the form into rows */
  .input-row {
    flex-wrap: wrap;
    gap: 6px;
  }

  /* Row 1: Callsign full width */
  .input-row > .input-field:first-child {
    flex: 1 1 100%;
  }

  /* Row 2: RST and State share equal thirds */
  .input-field--fixed {
    flex: 1 1 0;
    min-width: 56px;
  }

  /* Row 3: P2P, optional Park Ref, and Log button stay inline */
  .input-field--p2p  { flex: 0 0 auto; }
  .input-field--narrow { flex: 1 1 80px; }
  .input-field--btn  { flex: 0 0 auto; }

  /* Bigger tap target on the Log button */
  .add-button {
    padding: 8px 22px;
    font-size: 1rem;
  }

  .cancel-button,
  .update-button {
    padding: 8px 14px;
    font-size: 0.95rem;
  }
}
</style>
