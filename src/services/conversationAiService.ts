import { ref, watch, effectScope } from "vue";

const _scope = effectScope(true); // detached — not owned by any component
import { useChatStore } from "@/stores/chatStore";
import type { Message } from "@/types/message";
import type { Station } from "@/types/station";
import { useQsoUtils } from "@/composables/useQsoUtils";
import { useSettingsStore } from "@/stores/settingsStore";
import { useActivationStore } from "@/stores/activationStore";
import { US_STATES } from "@/constants/states";
import { getRandomParkForState } from "@/composables/usePotaParks";


export class ConversationAiService {
    private activeStationList = ref<Station[]>([]);
    private inQsoWithCallsign: string | null = null;
    private partialQueryTarget: string | null = null;
    private hunterLastMessage = new Map<string, string>();
    private lastActivationId: string | null = null;
    private lastProcessedLength = 0;
    private tutorialMode = false;
    private tutorialQsoCount = 0;
    private cqCount = 0;
    // Bumped when the service moves to a different activation, so replies still
    // pending for the previous one are dropped instead of landing in the new chat.
    private session = 0;

    enableTutorialMode(): void {
        this.session++;
        this.tutorialMode = true;
        this.tutorialQsoCount = 0;
        this.activeStationList.value = [];
        this.inQsoWithCallsign = null;
        this.cqCount = 0;
    }

    disableTutorialMode(): void {
        this.session++;
        this.tutorialMode = false;
        this.tutorialQsoCount = 0;
        this.activeStationList.value = [];
        this.inQsoWithCallsign = null;
        this.cqCount = 0;
    }

    constructor() {
        _scope.run(() => { this.setupWatcher(); });
    }

    prepareForActivation(activationId: string, historyLength: number): void {
        this.lastProcessedLength = historyLength;

        // Coming back to the same activation (e.g. from Preferences): the QSO in
        // progress, hunters and pending replies are all still live in memory.
        if (this.lastActivationId === activationId) return;

        this.session++;
        this.lastActivationId = activationId;
        this.partialQueryTarget = null;
        this.cqCount = 0;
        this.hunterLastMessage.clear();

        // Page refresh or a different activation: rebuild from what was saved
        const activation = useActivationStore().getById(activationId);
        const history = activation?.chatHistory ?? [];
        this.activeStationList.value = [...(activation?.activeHunters ?? [])];
        for (const hunter of this.activeStationList.value) {
            // Their reply never went out — let the activator send the exchange again
            if (hunter.qsoStep === 'ACTIVATOR_RST') hunter.qsoStep = 'HUNTER_CALL';
            const last = history.filter(m => m.originator === hunter.callsign).pop();
            if (last) this.hunterLastMessage.set(hunter.callsign, last.message);
        }
        this.inQsoWithCallsign =
            this.activeStationList.value.find(h => h.qsoStep === 'HUNTER_RST')?.callsign ?? null;
    }

    getActiveStations(): Station[] {
        return this.activeStationList.value;
    }

    sendMessage(message: Message): void {
        const chatStore = useChatStore();
        chatStore.addMessage(message.originator, message.message);
        // Save here as well as in OperationView, which may not be mounted when a reply lands
        if (this.lastActivationId) {
            useActivationStore().saveChatHistory(this.lastActivationId, chatStore.messages);
        }
    }

    private sendHunterMessage(hunter: Station, msg: string, applyErrors = false): void {
        const finalMsg = applyErrors ? this.withErrorNoise(msg) : msg;
        this.hunterLastMessage.set(hunter.callsign, finalMsg);
        this.sendMessage({ originator: hunter.callsign, message: finalMsg });
    }

    private withErrorNoise(message: string): string {
        const ERROR_CHARS = ['E', 'I', 'T', 'N', 'S', 'M'];
        return message.split(' ').map(token => {
            if (token.startsWith('<') || token.length <= 1 || Math.random() >= 0.01) {
                return token;
            }
            const breakAt = Math.floor(Math.random() * token.length) + 1;
            const partial = token.slice(0, breakAt);
            const errorChar = ERROR_CHARS[Math.floor(Math.random() * ERROR_CHARS.length)];
            return `${partial}${errorChar} <HH> ${token}`;
        }).join(' ');
    }

    private setupWatcher(): void {
        const chatStore = useChatStore();
        watch(() => chatStore.messages, async () => {
            const messages = chatStore.messages;
            if (messages.length === 0) { this.lastProcessedLength = 0; return; }

            // Guard: skip history being loaded back in on navigation
            if (messages.length <= this.lastProcessedLength) return;
            this.lastProcessedLength = messages.length;

            const lastMessage = messages[messages.length - 1];
            if (!lastMessage || lastMessage.originator !== 'You') return;

            await this.handleUserMessage(lastMessage);
        }, { deep: true });

        // Persist hunter state whenever the list or any hunter's qsoStep changes
        watch(this.activeStationList, () => {
            if (this.lastActivationId) {
                useActivationStore().saveHunters(this.lastActivationId, this.activeStationList.value);
            }
        }, { deep: true });
    }

    private normalizeUserMessage(msg: string): string {
        const upper = msg.trim().toUpperCase()
        return useSettingsStore().relaxedSpacing ? upper.replace(/\s+/g, '') : upper
    }

    private async handleUserMessage(message: Message): Promise<void> {
        const userMessage = this.normalizeUserMessage(message.message);

        if (userMessage.includes('CQ') && userMessage.includes('POTA')) {
            this.partialQueryTarget = null;
            await this.handleCQ();
            return;
        }

        const wantsRepeat = this.isRepeatRequest(userMessage);

        if (wantsRepeat && this.inQsoWithCallsign === null) {
            const target = this.partialQueryTarget
                ? this.activeStationList.value.find(s => s.callsign === this.partialQueryTarget)
                : undefined;
            if (target) {
                void this.repeatLastMessage(target);
            } else {
                for (const hunter of this.activeStationList.value) {
                    void this.repeatLastMessage(hunter);
                }
            }
            return;
        }

        if (wantsRepeat && this.inQsoWithCallsign) {
            const hunter = this.activeStationList.value.find(s => s.callsign === this.inQsoWithCallsign);
            if (hunter) void this.repeatLastMessage(hunter, true);
            return;
        }

        // Update the partial query target before dispatching.
        // If exactly one hunter matches a partial, focus subsequent bare "?" on them.
        if (this.inQsoWithCallsign === null) {
            const partialMatches = this.activeStationList.value.filter(h =>
                this.isPartialCallInMessage(userMessage, h.callsign.toUpperCase())
            );
            if (partialMatches.length === 1) {
                this.partialQueryTarget = partialMatches[0]!.callsign;
            } else if (partialMatches.length > 1) {
                this.partialQueryTarget = null;
            }
        }

        // Fire each hunter's response independently so their random delays don't stack
        // (copied first: starting a QSO can add waiting hunters to the list)
        const hunters = this.activeStationList.value.slice();
        for (const hunter of hunters) {
            if (this.inQsoWithCallsign !== null && this.inQsoWithCallsign !== hunter.callsign) {
                continue; // Another QSO in progress — stay silent
            }
            void this.processHunterResponse(userMessage, hunter);
        }
    }

    private async handleCQ(): Promise<void> {
        this.inQsoWithCallsign = null;

        if (this.tutorialMode) {
            // Always exactly one hunter: N9MET
            if (this.activeStationList.value.length === 0) {
                this.activeStationList.value.push(this.createHunter());
            }
            for (const hunter of this.activeStationList.value) {
                hunter.qsoStep = 'CQ';
                void this.hunterCallIn(hunter);
            }
            return;
        }

        const settings = useSettingsStore();
        const maxHunters = settings.hunterCount;

        if (settings.realisticCq) {
            this.cqCount++;
            // Probability grows 20% per CQ: 20% on first call, guaranteed by the 5th.
            const probability = Math.min(1.0, this.cqCount * 0.20);
            const slots = maxHunters - this.activeStationList.value.length;
            let spawned = 0;
            for (let i = 0; i < slots; i++) {
                if (Math.random() < probability) {
                    this.activeStationList.value.push(this.createHunter());
                    spawned++;
                }
            }
            // Hard guarantee: if nothing spawned by CQ #5, force at least one hunter
            if (spawned === 0 && this.cqCount >= 5 && slots > 0) {
                this.activeStationList.value.push(this.createHunter());
            }
        } else {
            // Normal mode: always fill all available slots immediately
            const needed = maxHunters - this.activeStationList.value.length;
            for (let i = 0; i < needed; i++) {
                this.activeStationList.value.push(this.createHunter());
            }
        }

        // All hunters (existing + newly spawned) re-call with independent random delays
        for (const hunter of this.activeStationList.value) {
            hunter.qsoStep = 'CQ';
            void this.hunterCallIn(hunter);
        }
    }

    // Spawn hunters quietly during an active QSO — they wait in the list and call in
    // once the current QSO ends (the QSO-end loop calls hunterCallIn on all remaining).
    private trySpawnWaitingHunters(): void {
        const settings = useSettingsStore();
        if (!settings.realisticCq) return;
        const probability = Math.min(1.0, this.cqCount * 0.20);
        const slots = settings.hunterCount - this.activeStationList.value.length;
        for (let i = 0; i < slots; i++) {
            if (Math.random() < probability) {
                this.activeStationList.value.push(this.createHunter());
            }
        }
    }

    private async hunterCallIn(hunter: Station): Promise<void> {
        if (!(await this.replyDelay())) return;

        // If a QSO started while we were waiting, stay silent
        if (this.inQsoWithCallsign !== null) return;

        hunter.qsoStep = 'HUNTER_CALL';
        const call = hunter.callsign.toUpperCase();
        const callMsg = hunter.park2parkID
            ? (Math.random() < 0.5 ? `${call} P2P` : `P2P ${call}`)
            : call;
        this.sendHunterMessage(hunter, callMsg);
    }

    private async repeatLastMessage(hunter: Station, bypassQsoGuard = false): Promise<void> {
        const last = this.hunterLastMessage.get(hunter.callsign);
        if (!last) return;
        if (!(await this.replyDelay())) return;
        if (!bypassQsoGuard && this.inQsoWithCallsign !== null) return;
        if (bypassQsoGuard && this.inQsoWithCallsign !== hunter.callsign) return;
        this.sendMessage({ originator: hunter.callsign, message: last });
    }

    private async processHunterResponse(userMessage: string, hunter: Station): Promise<void> {
        const hunterCall = hunter.callsign.toUpperCase();

        if (hunter.qsoStep === 'HUNTER_CALL') {
            if (this.isCallConfirmationQuery(userMessage, hunterCall)) {
                if (!(await this.replyDelay())) return;
                this.sendHunterMessage(hunter, `R R ${hunter.callsign}`, true);

            } else if (this.isFullCallInMessage(userMessage, hunterCall)) {
                this.inQsoWithCallsign = hunter.callsign; // Lock — others go silent
                this.trySpawnWaitingHunters(); // realistic CQ: queue hunters mid-QSO
                hunter.qsoStep = 'ACTIVATOR_RST';
                if (!(await this.replyDelay())) return;

                const rst = this.generateRST();
                const stateCode = hunter.state.code.toUpperCase();
                const parkRef = hunter.park2parkID?.replace(/^US-/, 'K') ?? null
                const msg = parkRef
                    ? `<BK> TU UR ${rst} ${rst} ${parkRef} ${parkRef} ${stateCode} ${stateCode} <BK>`
                    : `<BK> TU UR ${rst} ${rst} ${stateCode} ${stateCode} <BK>`;
                this.sendHunterMessage(hunter, msg, true);
                hunter.qsoStep = 'HUNTER_RST';

                if (this.lastActivationId) {
                    useActivationStore().addGroundTruth(this.lastActivationId, {
                        callsign: hunter.callsign,
                        rst,
                        stateCode: hunter.state.code.toUpperCase(),
                        park2parkId: hunter.park2parkID ?? null,
                    })
                }

            } else if (this.isAddressingAnotherHunter(userMessage, hunterCall)) {
                return; // The activator is talking to someone else — stay silent

            } else if (
                this.isExchangeLike(userMessage) &&
                (this.isPartialCallInMessage(userMessage, hunterCall) || this.isCallsignError(userMessage, hunterCall))
            ) {
                if (!(await this.replyDelay())) return;
                if (this.isBusyWithAnother(hunter)) return;
                this.sendHunterMessage(hunter, `NN ${hunterCall}`, true);

            } else if (this.isPartialCallInMessage(userMessage, hunterCall)) {
                if (!(await this.replyDelay())) return;
                if (this.isBusyWithAnother(hunter)) return;
                this.sendHunterMessage(hunter, hunterCall, true);

            } else if (this.isCallsignError(userMessage, hunterCall)) {
                if (!(await this.replyDelay())) return;
                if (this.isBusyWithAnother(hunter)) return;
                this.sendHunterMessage(hunter, `NN ${hunterCall}`, true);
            }

        } else if (hunter.qsoStep === 'HUNTER_RST' && this.isCallConfirmationQuery(userMessage, hunterCall)) {
            if (!(await this.replyDelay())) return;
            this.sendHunterMessage(hunter, `R R ${hunter.callsign}`, true);

        } else if (hunter.qsoStep === 'HUNTER_RST' && userMessage.includes('73')) {
            hunter.qsoStep = 'ACTIVATOR_FINISH';
            if (!(await this.replyDelay())) return;

            this.sendHunterMessage(hunter, 'EE');
            hunter.qsoStep = 'HUNTER_FINISH';
            if (this.tutorialMode) this.tutorialQsoCount++;

            const remaining = this.activeStationList.value.filter(s => s.callsign !== hunter.callsign);
            this.activeStationList.value = remaining;
            this.hunterLastMessage.delete(hunter.callsign);
            this.inQsoWithCallsign = null;

            // Reset CQ counter when all hunters have been worked — next CQ starts fresh
            if (remaining.length === 0) this.cqCount = 0;

            // Remaining hunters re-call to signal they are still available
            for (const remainingHunter of remaining) {
                remainingHunter.qsoStep = 'CQ';
                void this.hunterCallIn(remainingHunter);
            }
        }
    }

    // Another hunter may have claimed the QSO while this one was waiting to reply
    private isBusyWithAnother(hunter: Station): boolean {
        return this.inQsoWithCallsign !== null && this.inQsoWithCallsign !== hunter.callsign;
    }

    // "?", "AGN", "AGN?", "PSE AGN", "RPT", optionally wrapped in BK
    private isRepeatRequest(message: string): boolean {
        const compact = message.replace(/[\s<>]/g, '');
        return /^\?+$/.test(compact)
            || (/^(?:PSE|AGN|RPT|BK|\?)+$/.test(compact) && /AGN|RPT/.test(compact));
    }

    private isFullCallInMessage(message: string, callsign: string): boolean {
        if (useSettingsStore().relaxedSpacing) return message.includes(callsign)
        return message.split(/\s+/).includes(callsign);
    }

    private isCallConfirmationQuery(message: string, callsign: string): boolean {
        if (useSettingsStore().relaxedSpacing) return message.includes(`${callsign}?`)
        return message.split(/\s+/).some(word => word === `${callsign}?`);
    }

    private isExchangeLike(message: string): boolean {
        const trimmed = message.trimEnd();
        return trimmed.endsWith('BK') || trimmed.endsWith('<BK>');
    }

    private isPartialCallInMessage(message: string, callsign: string): boolean {
        if (useSettingsStore().relaxedSpacing) {
            if (message.includes(callsign)) return false
            // Match any prefix of length ≥ 2 that appears in the space-collapsed message
            for (let len = 2; len < callsign.length; len++) {
                if (message.includes(callsign.slice(0, len))) return true
            }
            return false
        }
        return message.split(/\s+/).some(word => {
            if (word === callsign) return false;

            const knownPart = word.replace(/\?+$/, '');
            if (knownPart.length === 0) return false;

            if (knownPart.includes('?')) return this.wildcardMatch(knownPart, callsign);

            return callsign.includes(knownPart);
        });
    }

    private isAddressingAnotherHunter(message: string, thisCallsign: string): boolean {
        return this.activeStationList.value.some(station => {
            const call = station.callsign.toUpperCase();
            return call !== thisCallsign && this.isFullCallInMessage(message, call);
        });
    }

    private isCallsignError(message: string, callsign: string): boolean {
        // Skip error-correction in relaxed-spacing mode — the collapsed string
        // makes per-token Levenshtein distance meaningless.
        if (useSettingsStore().relaxedSpacing) return false
        return message.split(/\s+/).some(word =>
            word !== callsign && this.levenshtein(word, callsign) === 1
        );
    }

    private levenshtein(a: string, b: string): number {
        let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
        for (let i = 1; i <= a.length; i++) {
            const curr = [i];
            for (let j = 1; j <= b.length; j++) {
                curr[j] = a[i - 1] === b[j - 1]
                    ? prev[j - 1]!
                    : 1 + Math.min(prev[j]!, curr[j - 1]!, prev[j - 1]!);
            }
            prev = curr;
        }
        return prev[b.length]!;
    }

    private wildcardMatch(pattern: string, str: string): boolean {
        if (pattern.length !== str.length) return false;
        const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        const regexStr = escaped.replace(/\?/g, '.');
        return new RegExp(`^${regexStr}$`, 'i').test(str);
    }

    private generateRST(): string {
        if (this.tutorialMode) return '5NN';
        const sOptions = [5, 7, 8, 9, 9, 9];
        const tOptions = [7, 7, 9, 9];
        const s = sOptions[Math.floor(Math.random() * sOptions.length)]!;
        const t = tOptions[Math.floor(Math.random() * tOptions.length)]!;
        const format9 = (n: number) => n === 9 && Math.random() < 0.95 ? 'N' : String(n);
        return `5${format9(s)}${format9(t)}`;
    }

    // Resolves false if the service moved to another activation during the wait
    private async replyDelay(): Promise<boolean> {
        const session = this.session;
        const ms = this.tutorialMode
            ? 500 + Math.random() * 400
            : Math.random() * 1000 + 1000;
        await new Promise(resolve => setTimeout(resolve, ms));
        return session === this.session;
    }

    private createHunter(callsign?: string): Station {
        if (this.tutorialMode) {
            const isSecond = this.tutorialQsoCount > 0
            return {
                callsign: isSecond ? 'KM4BE' : 'N9MET',
                state: { code: 'OH', name: 'Ohio' },
                park2parkID: isSecond ? 'US-1964' : null,
                qsoStep: 'CQ',
                frequency: 700,
                wpm: 15,
            };
        }
        const state = US_STATES[Math.floor(Math.random() * US_STATES.length)] ?? { code: 'OH', name: 'Ohio' };
        const frequency = Math.floor(Math.random() * 401) + 400;
        const maxWpm = useSettingsStore().hunterMaxWpm;
        const minWpm = Math.max(5, maxWpm - 5);
        const wpm = Math.floor(Math.random() * (maxWpm - minWpm + 1)) + minWpm;
        const park2parkID = Math.random() < 0.08
            ? (getRandomParkForState(state.code)?.reference ?? null)
            : null;
        return {
            callsign: callsign ?? useQsoUtils().generateCall(),
            state,
            park2parkID,
            qsoStep: 'CQ',
            frequency,
            wpm,
        };
    }
}

let _instance: ConversationAiService | null = null;
export function getConversationAiService(): ConversationAiService {
    if (!_instance) _instance = new ConversationAiService();
    return _instance;
}
