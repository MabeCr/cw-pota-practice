import { defineStore } from 'pinia';
import type { QsoValidationMode } from '@/types/activation';
import { FILTER_WIDE } from '@/audio/receiver';
import { MAX_POWER_WATTS } from '@/audio/signal';

export type KeyerType = 'straight' | 'iambic-a' | 'iambic-b';
export type ChatVisibility = 'show' | 'blur' | 'hide';
export type AppTheme = 'light' | 'dark' | 'warm';
export type MobileInputMethod = 'on-screen' | 'keyboard';
export type { QsoValidationMode };

const STORAGE_KEY = 'cw-pota-settings';

function loadFromStorage() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

function saveToStorage(state: ReturnType<typeof defaultState>) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function defaultState() {
    const saved = loadFromStorage();
    return {
        callsign:   (saved.callsign   as string)    ?? '',
        frequency:  (saved.frequency  as number)    ?? 600,
        wpm:        (saved.wpm        as number)    ?? 20,
        rampTime:   (saved.rampTime   as number)    ?? 8,        // ms
        hunterMaxWpm:   (saved.hunterMaxWpm   as number) ?? 20,
        hunterCount:    (saved.hunterCount    as number) ?? 3,
        noiseLevel:     (saved.noiseLevel     as number) ?? 15,
        powerWatts:     (saved.powerWatts     as number) ?? MAX_POWER_WATTS,
        filterWidth:    (saved.filterWidth    as number) ?? FILTER_WIDE,  // Hz
        filterCenter:   (saved.filterCenter   as number) ?? 600,          // Hz
        ditKey:         (saved.ditKey         as string)         ?? 'BracketLeft',
        dahKey:         (saved.dahKey         as string)         ?? 'BracketRight',
        keyerType:      (saved.keyerType      as KeyerType)      ?? 'iambic-a' as KeyerType,
        chatVisibility:  (saved.chatVisibility  as ChatVisibility)      ?? 'show'  as ChatVisibility,
        qsoValidation:   (saved.qsoValidation   as QsoValidationMode)   ?? 'none'  as QsoValidationMode,
        theme:              (saved.theme              as AppTheme)          ?? 'light' as AppTheme,
        guidedQsos:         (saved.guidedQsos         as boolean)           ?? false,
        relaxedSpacing:     (saved.relaxedSpacing     as boolean)           ?? false,
        qsbEnabled:         (saved.qsbEnabled         as boolean)           ?? false,
        realisticCq:        (saved.realisticCq        as boolean)           ?? false,
        mobileInputMethod:  (saved.mobileInputMethod  as MobileInputMethod) ?? 'on-screen' as MobileInputMethod,
    };
}

export const useSettingsStore = defineStore('settings', {
    state: defaultState,
    actions: {
        setCallsign(value: string) {
            this.callsign = value.toUpperCase();
            saveToStorage(this.$state);
        },
        setFrequency(value: number) {
            this.frequency = value;
            saveToStorage(this.$state);
        },
        setWpm(value: number) {
            this.wpm = value;
            saveToStorage(this.$state);
        },
        setRampTime(value: number) {
            this.rampTime = value;
            saveToStorage(this.$state);
        },
        setHunterMaxWpm(value: number) {
            this.hunterMaxWpm = value;
            saveToStorage(this.$state);
        },
        setHunterCount(value: number) {
            this.hunterCount = value;
            saveToStorage(this.$state);
        },
        setNoiseLevel(value: number) {
            this.noiseLevel = value;
            saveToStorage(this.$state);
        },
        setPowerWatts(value: number) {
            this.powerWatts = value;
            saveToStorage(this.$state);
        },
        setFilter(width: number, center: number) {
            this.filterWidth = width;
            this.filterCenter = center;
            saveToStorage(this.$state);
        },
        setDitKey(value: string) {
            this.ditKey = value;
            saveToStorage(this.$state);
        },
        setDahKey(value: string) {
            this.dahKey = value;
            saveToStorage(this.$state);
        },
        setKeyerType(value: KeyerType) {
            this.keyerType = value;
            saveToStorage(this.$state);
        },
        setChatVisibility(value: ChatVisibility) {
            this.chatVisibility = value;
            saveToStorage(this.$state);
        },
        setQsoValidation(value: QsoValidationMode) {
            this.qsoValidation = value;
            saveToStorage(this.$state);
        },
        setTheme(value: AppTheme) {
            this.theme = value;
            saveToStorage(this.$state);
        },
        setGuidedQsos(value: boolean) {
            this.guidedQsos = value;
            saveToStorage(this.$state);
        },
        setRelaxedSpacing(value: boolean) {
            this.relaxedSpacing = value;
            saveToStorage(this.$state);
        },
        setQsbEnabled(value: boolean) {
            this.qsbEnabled = value;
            saveToStorage(this.$state);
        },
        setRealisticCq(value: boolean) {
            this.realisticCq = value;
            saveToStorage(this.$state);
        },
        setMobileInputMethod(value: MobileInputMethod) {
            this.mobileInputMethod = value;
            saveToStorage(this.$state);
        },
    },
});
