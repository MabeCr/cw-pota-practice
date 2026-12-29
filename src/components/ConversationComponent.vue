<script lang="ts" setup>
import { ref, reactive, useTemplateRef, nextTick, watch, onMounted, onBeforeUnmount } from 'vue';
import { useChatStore } from '../stores/chatStore';
import { getConversationAiService } from '@/services/conversationAiService';
import { useMorse, suspendAudio, startBackgroundNoise } from '@/composables/useMorse';
import KeyerComponent from '@/components/KeyerComponent.vue';
import GuidedInput from '@/components/GuidedInput.vue';
import { useSettingsStore } from '@/stores/settingsStore';
import { useQsoGuide } from '@/composables/useQsoGuide';
import { normalizeProsigns } from '@/utils/prosigns';
import type { MorseTimeline } from '@/utils/morseTimeline';

const props = defineProps<{
    readonly?: boolean
    activationId: string
    parkCallsign?: string
    parkState?: string
    parkReference?: string
}>()
const settings = useSettingsStore()

const chatStore = useChatStore();
const conversationAiService = getConversationAiService();
const { playMorse, volume, isMuted, setVolume, toggleMute } = useMorse();

// Cache each hunter's audio config on first message so "EE" (sent after
// the station is removed from the active list) still uses the right settings.
const stationAudioCache = new Map<string, { frequency: number; wpm: number }>();

const message = ref('');
const activeHuntersCount = ref(conversationAiService.getActiveStations().length);

const { expectedText, hintLabel, callerCallsigns, onUserSend, onHunterMessage } = useQsoGuide(
    props.activationId,
    props.parkCallsign ?? settings.callsign,
    props.parkState ?? '',
    props.parkReference ?? '',
    message,
)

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
chatStore.messages.forEach((msg, index) => {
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

let lastAnimatedIndex = chatStore.messages.length - 1;

watch(
  () => chatStore.messages.length,
  (newLength) => {
    for (let i = lastAnimatedIndex + 1; i < newLength; i++) {
      const msg = chatStore.messages[i];
      if (msg && msg.originator !== 'You') {
        if (!stationAudioCache.has(msg.originator)) {
          const station = conversationAiService.getActiveStations().find(s => s.callsign === msg.originator);
          if (station) {
            stationAudioCache.set(msg.originator, { frequency: station.frequency, wpm: station.wpm });
          }
        }
        const audio = stationAudioCache.get(msg.originator);
        const timeline = playMorse(msg.message, audio?.wpm, audio?.frequency);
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
  if (props.readonly) return;
  if (message.value.trim()) {
    const raw = message.value.trim();
    if (settings.guidedQsos) onUserSend(raw);
    chatStore.addMessage('You', normalizeProsigns(raw));
    message.value = '';
  }
}

watch(
  () => conversationAiService.getActiveStations(),
  () => {
    activeHuntersCount.value = conversationAiService.getActiveStations().length;
  },
  { deep: true }
);

onMounted(() => {
  startBackgroundNoise();
});

onBeforeUnmount(() => {
  revealTimers.forEach(clearTimeout);
  suspendAudio();
});

watch(
  () => chatStore.messages.length,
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
    <div class="chat-header">
      <h2 class="chat-title">Activation Chat</h2>
    </div>
    <div
      v-if="settings.chatVisibility !== 'hide'"
      class="chat-container"
      ref="chatContainer"
      :class="{ 'chat-container--blur': settings.chatVisibility === 'blur' }"
      data-tutorial="chat-area"
    >
      <div
        v-for="(msg, index) in chatStore.messages"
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
      <span class="active-hunters">Active Hunters: {{ activeHuntersCount }}</span>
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

    <div class="volume-control" data-tutorial="volume-control">
      <button class="mute-button" @click="toggleMute" :title="isMuted ? 'Unmute' : 'Mute'">
        {{ isMuted ? '🔇' : '🔊' }}
      </button>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="volume"
        @input="setVolume(parseFloat(($event.target as HTMLInputElement).value))"
        class="volume-slider"
      />
    </div>

    <KeyerComponent @character="onKeyerCharacter" @delete-word="onKeyerDeleteWord" @send="sendMessage" />
  </div>
</template>

<style scoped>
.conversation-input-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  height: 80vh;
  width: 100%;
  padding-top: 20px;
  box-sizing: border-box;
}

.chat-header {
  width: 80%;
  margin-bottom: 14px;
  flex-shrink: 0;
}

.chat-title {
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0;
  letter-spacing: 0.02em;
  text-transform: uppercase;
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
  height: 100%;
  width: 80%;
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
  margin-bottom: 10px;
  padding: 10px;
  background-color: var(--bg-surface-alt);
  border-radius: 5px;
  font-size: 14px;
}

.active-hunters {
  font-weight: bold;
  color: var(--text-secondary);
}

.volume-control {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 80%;
  max-width: 80%;
  margin-top: 12px;
}

.mute-button {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 20px;
  padding: 0;
  line-height: 1;
}

.volume-slider {
  flex: 1;
  cursor: pointer;
  accent-color: var(--accent);
}

/* ── Mobile overrides ────────────────────────────────────────────── */

@media (max-width: 768px) {
  .conversation-input-container {
    height: 100%;
    padding-top: 12px;
  }

  .chat-header,
  .chat-container,
  .chat-hidden-placeholder,
  .chat-input,
  .volume-control,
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
