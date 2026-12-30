import type { Activation, GroundTruthEntry } from "@/types/activation";
import type { Station } from "@/types/station";
import { useQsoUtils } from "@/composables/useQsoUtils";
import { useSettingsStore } from "@/stores/settingsStore";
import { US_STATES } from "@/constants/states";
import { answerChance, powerLoss } from "@/audio/signal";
import { getRandomParkForState } from "@/composables/usePotaParks";

// Most hunters are solid copy, a few are down near the noise
const SIGNALS = [3, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9];

// Replaces the random hunters with fixed ones, one at a time
export interface HunterScript {
    nextHunter: (worked: number) => Station;
    rst: string;
    replyDelayMs: () => number;
}

// What the engine needs from the session it plays in
export interface HunterEngineHost {
    record: Activation;
    say: (station: Station, message: string) => void;
    recordExchange: (entry: GroundTruthEntry) => void;
}

// Plays every hunter on frequency: decides who calls, who answers and what they send.
export class HunterEngine {
    private inQsoWithCallsign: string | null = null;
    private partialQueryTarget: string | null = null;
    private hunterLastMessage = new Map<string, string>();
    private worked = 0;
    private cqCount = 0;
    private stopped = false;

    constructor(private readonly host: HunterEngineHost, private readonly script?: HunterScript) {
        // Pick up where a saved activation left off
        for (const hunter of this.stations) {
            // Their reply never went out — let the activator send the exchange again
            if (hunter.qsoStep === 'ACTIVATOR_RST') hunter.qsoStep = 'HUNTER_CALL';
            const last = host.record.chatHistory.filter(m => m.originator === hunter.callsign).pop();
            if (last) this.hunterLastMessage.set(hunter.callsign, last.message);
        }
        this.inQsoWithCallsign = this.stations.find(h => h.qsoStep === 'HUNTER_RST')?.callsign ?? null;
    }

    // Replies still pending are dropped
    stop(): void {
        this.stopped = true;
    }

    private get stations(): Station[] {
        return this.host.record.activeHunters ?? [];
    }

    private set stations(stations: Station[]) {
        this.host.record.activeHunters = stations;
    }

    private sendHunterMessage(hunter: Station, msg: string, applyErrors = false): void {
        const finalMsg = applyErrors ? this.withErrorNoise(msg) : msg;
        this.hunterLastMessage.set(hunter.callsign, finalMsg);
        this.host.say(hunter, finalMsg);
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

    private normalizeUserMessage(msg: string): string {
        const upper = msg.trim().toUpperCase()
        return useSettingsStore().relaxedSpacing ? upper.replace(/\s+/g, '') : upper
    }

    // React to something the activator sent
    hear(message: string): void {
        const userMessage = this.normalizeUserMessage(message);

        if (userMessage.includes('CQ') && userMessage.includes('POTA')) {
            this.partialQueryTarget = null;
            this.handleCQ();
            return;
        }

        const wantsRepeat = this.isRepeatRequest(userMessage);

        if (wantsRepeat && this.inQsoWithCallsign === null) {
            const target = this.partialQueryTarget
                ? this.stations.find(s => s.callsign === this.partialQueryTarget)
                : undefined;
            if (target) {
                void this.repeatLastMessage(target);
            } else {
                for (const hunter of this.stations) {
                    void this.repeatLastMessage(hunter);
                }
            }
            return;
        }

        if (wantsRepeat && this.inQsoWithCallsign) {
            const hunter = this.stations.find(s => s.callsign === this.inQsoWithCallsign);
            if (hunter) void this.repeatLastMessage(hunter, true);
            return;
        }

        // Update the partial query target before dispatching.
        // If exactly one hunter matches a partial, focus subsequent bare "?" on them.
        if (this.inQsoWithCallsign === null) {
            const partialMatches = this.stations.filter(h =>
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
        const hunters = this.stations.slice();
        for (const hunter of hunters) {
            if (this.inQsoWithCallsign !== null && this.inQsoWithCallsign !== hunter.callsign) {
                continue; // Another QSO in progress — stay silent
            }
            void this.processHunterResponse(userMessage, hunter);
        }
    }

    private handleCQ(): void {
        this.inQsoWithCallsign = null;

        if (this.script) {
            // Always exactly one hunter
            if (this.stations.length === 0) {
                this.stations.push(this.script.nextHunter(this.worked));
            }
            for (const hunter of this.stations) {
                hunter.qsoStep = 'CQ';
                void this.hunterCallIn(hunter);
            }
            return;
        }

        const settings = useSettingsStore();
        this.cqCount++;
        const slots = settings.hunterCount - this.stations.length;
        const spawned = this.spawnHunters(slots, settings.realisticCq);
        // However weak the signal, somebody answers by the 5th CQ
        if (spawned === 0 && this.cqCount >= 5 && slots > 0) {
            this.stations.push(this.createHunter());
        }

        // All hunters (existing + newly spawned) re-call with independent random delays
        for (const hunter of this.stations) {
            hunter.qsoStep = 'CQ';
            void this.hunterCallIn(hunter);
        }
    }

    // Spawn hunters quietly during an active QSO — they wait in the list and call in
    // once the current QSO ends (the QSO-end loop calls hunterCallIn on all remaining).
    private trySpawnWaitingHunters(): void {
        const settings = useSettingsStore();
        if (!settings.realisticCq) return;
        this.spawnHunters(settings.hunterCount - this.stations.length, true);
    }

    // Each open slot fills if a hunter is around and can hear you. Realistic CQ makes
    // them show up gradually: 20% more likely per CQ, certain by the 5th.
    private spawnHunters(slots: number, gradual: boolean): number {
        const around = gradual ? Math.min(1, this.cqCount * 0.2) : 1;
        const probability = around * answerChance(useSettingsStore().powerWatts);
        let spawned = 0;
        for (let i = 0; i < slots; i++) {
            if (Math.random() < probability) {
                this.stations.push(this.createHunter());
                spawned++;
            }
        }
        return spawned;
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
        this.host.say(hunter, last);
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

                const rst = this.generateRST(hunter);
                const stateCode = hunter.state.code.toUpperCase();
                const parkRef = hunter.park2parkID?.replace(/^US-/, 'K') ?? null
                const msg = parkRef
                    ? `<BK> TU UR ${rst} ${rst} ${parkRef} ${parkRef} ${stateCode} ${stateCode} <BK>`
                    : `<BK> TU UR ${rst} ${rst} ${stateCode} ${stateCode} <BK>`;
                this.sendHunterMessage(hunter, msg, true);
                hunter.qsoStep = 'HUNTER_RST';

                this.host.recordExchange({
                    callsign: hunter.callsign,
                    rst,
                    stateCode,
                    park2parkId: hunter.park2parkID,
                    signal: hunter.signal,
                });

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
            this.worked++;

            const remaining = this.stations.filter(s => s.callsign !== hunter.callsign);
            this.stations = remaining;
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
        return this.stations.some(station => {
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

    // Their report of you. The path is the same both ways, so it follows how strong
    // they are here, less whatever your power setting costs you.
    private generateRST(hunter: Station): string {
        if (this.script) return this.script.rst;
        const tOptions = [7, 7, 9, 9];
        const heard = (hunter.signal ?? 9) - powerLoss(useSettingsStore().powerWatts) + Math.random() * 2 - 1;
        const s = Math.min(9, Math.max(1, Math.round(heard)));
        const t = tOptions[Math.floor(Math.random() * tOptions.length)]!;
        const format9 = (n: number) => n === 9 && Math.random() < 0.95 ? 'N' : String(n);
        return `5${format9(s)}${format9(t)}`;
    }

    // Resolves false if the session was closed during the wait
    private async replyDelay(): Promise<boolean> {
        const ms = this.script
            ? this.script.replyDelayMs()
            : Math.random() * 1000 + 1000;
        await new Promise(resolve => setTimeout(resolve, ms));
        return !this.stopped;
    }

    private createHunter(): Station {
        const state = US_STATES[Math.floor(Math.random() * US_STATES.length)] ?? { code: 'OH', name: 'Ohio' };
        const frequency = Math.floor(Math.random() * 401) + 400;
        const maxWpm = useSettingsStore().hunterMaxWpm;
        const minWpm = Math.max(5, maxWpm - 5);
        const wpm = Math.floor(Math.random() * (maxWpm - minWpm + 1)) + minWpm;
        const park2parkID = Math.random() < 0.08
            ? (getRandomParkForState(state.code)?.reference ?? null)
            : null;
        return {
            callsign: useQsoUtils().generateCall(),
            state,
            park2parkID,
            qsoStep: 'CQ',
            frequency,
            wpm,
            signal: SIGNALS[Math.floor(Math.random() * SIGNALS.length)]!,
        };
    }
}
