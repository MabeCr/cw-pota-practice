<script lang="ts" setup>
import { ref, computed, reactive, useTemplateRef, nextTick, watch, onMounted, onBeforeUnmount } from 'vue';
import type { ActivationSession } from '@/session/activationSession';
import { useMorse, suspendAudio, startBackgroundNoise } from '@/composables/useMorse';
import RadioPanel from '@/components/RadioPanel.vue';
import KeyerComponent from '@/components/KeyerComponent.vue';
import GuidedInput from '@/components/GuidedInput.vue';
import { useSettingsStore } from '@/stores/settingsStore';
import { useQsoGuide } from '@/composables/useQsoGuide';
import { normalizeProsigns } from '@/utils/prosigns';
import type { MorseTimeline } from '@/utils/morseTimeline';

// The session must not change while mounted — give the component a :key if it can
const props = defineProps<{ session: ActivationSession }>()
const settings = useSettingsStore()

const { playMorse } = useMorse();

const message = ref('');
const messages = computed(() => props.session.messages);
const readonly = computed(() => props.session.readonly);

const { expectedText, hintLabel, callerCallsigns, onUserSend, onHunterMessage } = useQsoGuide(props.session, message)

function onKeyerCharacter(char: string): void {
    // Drop a leading space: the keyer's inter-word timer can fire after the user
    // presses Enter to send (focus stays on the keyer, so cleanup() is not called).
    // That trailing word-space lands on the now-empty buffer and shifts every
    // subsequent character one position, making the guide show red incorrectly.
    if (char === ' ' && !message.value) return;
    message.value += char;
}

function onKeyerDeleteWord(): void {
    const trimmed = message.value.trimEnd();
    const lastSpace = trimmed.lastIndexOf(' ');
    message.value = lastSpace >= 0 ? trimmed.substring(0, lastSpace + 1) : '';
}

function getHunterColor(originator: string): string {
  let hash = 0;
  for (let i = 0; i < originator.length; i++) {
    hash = (hash * 31 + originator.charCodeAt(i)) & 0xffffffff;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 65%, 38%)`;
}

// Revealed text for each hunter message, keyed by message index
const displayedText = reactive<Record<number, string>>({});

// Hunters whose first transmission has finished. Until then the bubble's name is
// withheld, otherwise it would give away the callsign being copied.
const identifiedCalls = reactive(new Set<string>());

// Pre-fill history that was already in the store when this component mounted —
// those messages have already been seen so they should appear instantly.
messages.value.forEach((msg, index) => {
  if (msg.originator !== 'You') {
    displayedText[index] = msg.message;
    identifiedCalls.add(msg.originator);
  }
});

const revealTimers = new Set<ReturnType<typeof setTimeout>>();

function revealAt(seconds: number, fn: () => void): void {
  const timer = setTimeout(() => { revealTimers.delete(timer); fn(); }, seconds * 1000);
  revealTimers.add(timer);
}

// Show each character only once its Morse has finished sounding
function revealWithAudio(index: number, fullText: string, timeline: MorseTimeline, onComplete: () => void): void {
  displayedText[index] = '';
  for (const { time, length } of timeline.reveals) {
    revealAt(time, () => { displayedText[index] = fullText.slice(0, length); });
  }
  revealAt(timeline.duration, onComplete);
}

let lastAnimatedIndex = messages.value.length - 1;

watch(
  () => messages.value.length,
  (newLength) => {
    for (let i = lastAnimatedIndex + 1; i < newLength; i++) {
      const msg = messages.value[i];
      if (msg && msg.originator !== 'You') {
        const audio = props.session.voiceOf(msg.originator);
        const timeline = playMorse(msg.message, audio?.wpm, audio?.frequency, audio?.signal);
        revealWithAudio(i, msg.message, timeline, () => {
          identifiedCalls.add(msg.originator);
          if (settings.guidedQsos) onHunterMessage(msg.originator);
        });
      }
    }
    lastAnimatedIndex = newLength - 1;
  }
);

const chatContainer = useTemplateRef('chatContainer');

function sendMessage() {
  if (readonly.value) return;
  if (message.value.trim()) {
    const raw = message.value.trim();
    if (settings.guidedQsos) onUserSend(raw);
    props.session.send(normalizeProsigns(raw));
    message.value = '';
  }
}

onMounted(() => {
  startBackgroundNoise();
});

onBeforeUnmount(() => {
  revealTimers.forEach(clearTimeout);
  suspendAudio();
});

watch(
  () => messages.value.length,
  async () => {
    await nextTick();
    const container = chatContainer.value;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="conversation-input-container">
    <RadioPanel />
    <div
      v-if="settings.chatVisibility !== 'hide'"
      class="chat-container"
      ref="chatContainer"
      :class="{ 'chat-container--blur': settings.chatVisibility === 'blur' }"
      data-tutorial="chat-area"
    >
      <div
        v-for="(msg, index) in messages"
        :key="index"
        class="chat-message"
        :class="msg.originator === 'You' ? 'message-self' : 'message-other'"
        :style="msg.originator !== 'You' ? { backgroundColor: getHunterColor(msg.originator) } : {}"
      >
        <div class="message-name">{{ msg.originator === 'You' || identifiedCalls.has(msg.originator) ? msg.originator : 'Receiving…' }}</div>
        <div class="message-text">{{ msg.originator !== 'You' ? displayedText[index] : msg.message }}</div>
      </div>
    </div>
    <div v-else class="chat-hidden-placeholder">
      Messages hidden
    </div>
    <div class="qso-status-header">
      <span class="active-hunters">Active Hunters: {{ session.hunters.length }}</span>
    </div>
    <div class="input-container" :class="{ 'input-container--disabled': readonly }">
      <GuidedInput
        v-if="settings.guidedQsos"
        v-model="message"
        :expected-text="expectedText"
        :hint-label="hintLabel"
        :caller-callsigns="callerCallsigns"
        :readonly="readonly"
        @send="sendMessage"
      />
      <textarea
        v-else
        v-model="message"
        class="chat-input"
        @input="message = message.toUpperCase()"
        placeholder="Type your message here..."
        @keydown.enter.prevent="sendMessage()"
        :disabled="readonly"
      ></textarea>
      <div class="send-button-container">
        <button class="send-button" @click="sendMessage()" :disabled="readonly">Send</button>
      </div>
    </div>

    <KeyerComponent @character="onKeyerCharacter" @delete-word="onKeyerDeleteWord" @send="sendMessage" />
  </div>
</template>

<style scoped>
.conversation-input-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  height: 100%;
  width: 100%;
  padding: 20px 0 16px;
  box-sizing: border-box;
  overflow-y: auto;
}

.chat-container {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow-y: auto;
  padding: 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 16px;
  resize: none;
  min-height: 140px; /* stay readable on short screens; the column scrolls instead */
  width: 80%;
  box-sizing: border-box;
  background: var(--bg-surface);
}

.chat-hidden-placeholder {
  flex: 1;
  width: 80%;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--border-default);
  border-radius: 6px;
  color: var(--text-faint);
  font-size: 0.78rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.chat-container--blur .chat-message {
  filter: blur(6px);
  transition: filter 0.2s ease;
  user-select: none;
}

.chat-container--blur .chat-message:hover {
  filter: blur(0);
  user-select: auto;
}

.chat-message {
  display: flex;
  flex-direction: column;
  margin-bottom: 1vh;
  padding: 8px 12px;
  border-radius: 8px;
  max-width: 80%;
}

.message-name {
  font-weight: bold;
  font-size: 0.85em;
  margin-bottom: 4px;
  opacity: 0.8;
}

.message-text {
  font-size: 1em;
}

.message-self {
  align-self: flex-start;
  background-color: var(--msg-self-bg);
  border: 1px solid var(--msg-self-border);
  color: var(--text-primary);
}

.message-other {
  align-self: flex-end;
  color: white;
}

.chat-input {
  flex: 1;
  padding: 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 16px;
  resize: none;
  height: 80vh;
  width: 80%;
  background: var(--bg-input);
  color: var(--text-primary);
}

.input-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
}

.input-container--disabled {
  opacity: 0.5;
  pointer-events: none;
}

.send-button-container {
  display: flex;
  align-items: center;
  margin-top: 10px;
}

.send-button {
  padding: 10px 20px;
  background-color: var(--accent);
  color: white;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  font-size: 16px;
}

.send-button:hover {
  background-color: var(--accent-hover);
}

.qso-status-header {
  display: flex;
  justify-content: center;
  width: 100%;
  max-width: 80%;
  box-sizing: border-box;
  margin-bottom: 10px;
  padding: 6px 10px;
  background-color: var(--bg-surface-alt);
  border-radius: 5px;
  font-size: 14px;
}

.active-hunters {
  font-weight: bold;
  color: var(--text-secondary);
}

/* ── Mobile overrides ────────────────────────────────────────────── */

@media (max-width: 768px) {
  .conversation-input-container {
    height: 100%;
    padding-top: 12px;
  }

  .chat-container,
  .chat-hidden-placeholder,
  .chat-input,
  .qso-status-header {
    width: 95%;
    max-width: 95%;
  }

  .send-button {
    padding: 13px 28px;
    font-size: 1rem;
  }

  /* Compact textarea — 80vh is far too tall on mobile and breaks the layout */
  .chat-input {
    height: 56px;
    flex: none;
  }
}
</style>
