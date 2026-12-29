// jsdom doesn't implement matchMedia, which useMobileDetect reads at import time
window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
})) as unknown as typeof window.matchMedia
