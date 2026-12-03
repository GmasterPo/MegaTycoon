/**
 * Tiny synthesized UI sound. No assets, no dependencies — a short envelope on an
 * oscillator per event, created lazily on the first user gesture so browsers
 * allow it. The Settings toggle decides whether anything is played.
 */

let context = null;

const TONES = {
  click: { frequency: 520, duration: 0.05, type: 'sine', gain: 0.035 },
  good: { frequency: 660, duration: 0.12, type: 'triangle', gain: 0.055 },
  gold: { frequency: 880, duration: 0.2, type: 'triangle', gain: 0.07 },
  bad: { frequency: 180, duration: 0.16, type: 'sawtooth', gain: 0.04 },
  draw: { frequency: 740, duration: 0.22, type: 'sine', gain: 0.06 },
};

/**
 * Create or resume the shared AudioContext. Mobile WebViews keep audio blocked
 * until a real user gesture, so this is wired to the first tap below.
 */
function unlockAudio() {
  try {
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContext) return;
    context = context ?? new AudioContext();
    if (context.state === 'suspended') context.resume()?.catch?.(() => {});
  } catch {
    /* a blocked WebView is fine: sound is optional */
  }
}

// Android Capacitor starts the AudioContext suspended; the first touch or click
// unlocks it once, and later sounds reuse the same context.
if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });
  globalThis.addEventListener('touchstart', unlockAudio, { once: true, passive: true });
}

/** Play one UI tone. Silently does nothing when sound is off or audio is blocked. */
export function playSound(kind = 'click', enabled = true) {
  if (!enabled) return;
  try {
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContext) return;
    context = context ?? new AudioContext();
    if (context.state === 'suspended') context.resume();

    const tone = TONES[kind] ?? TONES.click;
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = tone.type;
    oscillator.frequency.setValueAtTime(tone.frequency, now);
    if (kind === 'gold' || kind === 'draw') oscillator.frequency.exponentialRampToValueAtTime(tone.frequency * 1.5, now + tone.duration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(tone.gain, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.duration);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + tone.duration + 0.03);
  } catch {
    /* audio is a nicety: never let it break a purchase */
  }
}
