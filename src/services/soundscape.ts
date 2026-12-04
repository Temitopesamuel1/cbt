import { useEffect, useState } from 'react';
import confetti from 'canvas-confetti';

export type UiSfxType = 'click' | 'portal' | 'success' | 'spark';

interface SoundscapeSnapshot {
  musicPlaying: boolean;
  sfxEnabled: boolean;
  volume: number;
}

const SFX_STORAGE_KEY = 'hws_ui_sfx_enabled';
const MUSIC_PAUSED_STORAGE_KEY = 'hws_bg_music_paused';

class CampusSoundscapeEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private musicTimer: number | null = null;
  private step = 0;
  private musicPlaying = false;
  private userPaused = false;
  private sfxEnabled = true;
  private volume = 0.34;
  private autoUnlockAttached = false;
  private autoInitialized = false;
  private listeners = new Set<(snap: SoundscapeSnapshot) => void>();

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        const storedSfx = localStorage.getItem(SFX_STORAGE_KEY);
        if (storedSfx === 'false') this.sfxEnabled = false;
        const storedPaused = localStorage.getItem(MUSIC_PAUSED_STORAGE_KEY);
        if (storedPaused === 'true') this.userPaused = true;
      } catch {}
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;

    if (!this.ctx) {
      this.ctx = new Ctx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 1;

      const lowPass = this.ctx.createBiquadFilter();
      lowPass.type = 'lowpass';
      lowPass.frequency.value = 2100;
      lowPass.Q.value = 0.7;

      this.musicGain.connect(this.masterGain);
      this.masterGain.connect(lowPass);
      lowPass.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private detachAutoUnlock() {
    if (!this.autoUnlockAttached || typeof window === 'undefined') return;
    this.autoUnlockAttached = false;
    const events = ['pointerdown', 'pointerup', 'mousedown', 'touchstart', 'touchend', 'click', 'keydown'];
    events.forEach((evt) => window.removeEventListener(evt, this.handleFirstGesture, true));
  }

  private handleFirstGesture = () => {
    if (this.userPaused || !this.musicPlaying) {
      this.detachAutoUnlock();
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;
    ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running' && this.musicPlaying && !this.userPaused) {
          this.detachAutoUnlock();
          this.scheduleBeat();
        }
      })
      .catch(() => {});
  };

  private attachAutoUnlock() {
    if (this.autoUnlockAttached || typeof window === 'undefined') return;
    this.autoUnlockAttached = true;
    const events = ['pointerdown', 'pointerup', 'mousedown', 'touchstart', 'touchend', 'click', 'keydown'];
    events.forEach((evt) =>
      window.addEventListener(evt, this.handleFirstGesture, { capture: true, passive: true })
    );
  }

  initAutoMusic() {
    if (this.autoInitialized || typeof window === 'undefined') return;
    this.autoInitialized = true;
    if (!this.userPaused) {
      this.startMusic(false);
    }
  }

  private emit() {
    const snap = this.getSnapshot();
    this.listeners.forEach(fn => fn(snap));
  }

  getSnapshot(): SoundscapeSnapshot {
    return {
      musicPlaying: this.musicPlaying,
      sfxEnabled: this.sfxEnabled,
      volume: this.volume
    };
  }

  subscribe(listener: (snap: SoundscapeSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  setSfxEnabled(enabled: boolean) {
    this.sfxEnabled = enabled;
    try {
      localStorage.setItem(SFX_STORAGE_KEY, String(enabled));
    } catch {}
    this.emit();
  }

  toggleSfx() {
    this.setSfxEnabled(!this.sfxEnabled);
    if (this.sfxEnabled) this.playSfx('click');
  }

  setVolume(nextVol: number) {
    this.volume = Math.max(0.05, Math.min(0.6, nextVol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
    this.emit();
  }

  private playMusicNote(
    freq: number,
    duration: number,
    peakGain: number,
    type: OscillatorType = 'triangle',
    delay = 0
  ) {
    if (!this.ctx || !this.musicGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.musicGain);

    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  private scheduleBeat() {
    if (!this.musicPlaying || this.userPaused) return;
    if (!this.ctx || this.ctx.state !== 'running') {
      // Wait cleanly for browser audio unlock without stacking buffered beats
      this.attachAutoUnlock();
      return;
    }

    // Warm inspiring 4-bar campus progression: Cmaj9 -> Am9 -> Fmaj9 -> G6
    const chordProgression = [
      { bass: 130.81, pad: [261.63, 329.63, 392.0, 493.88], arp: [523.25, 587.33, 659.25, 783.99] },
      { bass: 110.0, pad: [220.0, 261.63, 329.63, 493.88], arp: [493.88, 523.25, 659.25, 783.99] },
      { bass: 174.61, pad: [261.63, 349.23, 440.0, 523.25], arp: [523.25, 659.25, 698.46, 880.0] },
      { bass: 196.0, pad: [246.94, 293.66, 392.0, 440.0], arp: [587.33, 659.25, 783.99, 987.77] }
    ];

    const chordIndex = Math.floor(this.step / 8) % chordProgression.length;
    const beatInBar = this.step % 8;
    const chord = chordProgression[chordIndex];

    // Warm chord pad on beat 0 of every bar
    if (beatInBar === 0) {
      this.playMusicNote(chord.bass, 2.8, 0.14, 'sine');
      chord.pad.forEach((f, idx) => {
        this.playMusicNote(f, 2.5, 0.045, 'triangle', idx * 0.035);
      });
    }

    // Gentle rhythmic marimba/kalimba melody across beats
    if (beatInBar % 2 === 0 || beatInBar === 5) {
      const noteFreq = chord.arp[beatInBar % chord.arp.length];
      this.playMusicNote(noteFreq, 0.52, 0.065, 'sine');
    }

    // Subtle soft sparkle octave on beat 6
    if (beatInBar === 6) {
      const sparkle = chord.arp[(this.step + 1) % chord.arp.length] * 1.5;
      if (sparkle < 1400) {
        this.playMusicNote(sparkle, 0.4, 0.03, 'sine');
      }
    }

    this.step = (this.step + 1) % 32;
  }

  startMusic(explicitUserAction = true) {
    if (explicitUserAction) {
      this.userPaused = false;
      try {
        localStorage.setItem(MUSIC_PAUSED_STORAGE_KEY, 'false');
      } catch {}
    }
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (this.musicGain && ctx) {
      this.musicGain.gain.cancelScheduledValues(ctx.currentTime);
      this.musicGain.gain.setTargetAtTime(1, ctx.currentTime, 0.04);
    }

    this.musicPlaying = true;
    this.emit();

    if (ctx.state === 'suspended') {
      this.attachAutoUnlock();
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running' && this.musicPlaying && !this.userPaused) {
            this.detachAutoUnlock();
            this.scheduleBeat();
          }
        })
        .catch(() => {});
    } else {
      this.scheduleBeat();
    }

    if (this.musicTimer === null) {
      this.musicTimer = window.setInterval(() => {
        this.scheduleBeat();
      }, 390);
    }
  }

  stopMusic(explicitUserAction = true) {
    this.musicPlaying = false;
    if (explicitUserAction) {
      this.userPaused = true;
      try {
        localStorage.setItem(MUSIC_PAUSED_STORAGE_KEY, 'true');
      } catch {}
    }
    this.detachAutoUnlock();
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.musicGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
    if (this.musicTimer !== null) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
    this.emit();
  }

  toggleMusic(): boolean {
    if (this.musicPlaying) {
      this.stopMusic(true);
      return false;
    } else {
      this.startMusic(true);
      return true;
    }
  }

  playSfx(type: UiSfxType) {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const tone = (freq: number, offset: number, dur: number, vol: number, wave: OscillatorType = 'sine') => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(vol, now + offset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.03);
    };

    if (type === 'click') {
      tone(587.33, 0, 0.06, 0.12, 'triangle');
      tone(880, 0.03, 0.07, 0.08, 'sine');
    } else if (type === 'portal') {
      tone(523.25, 0, 0.12, 0.14, 'triangle');
      tone(659.25, 0.07, 0.14, 0.14, 'sine');
      tone(783.99, 0.14, 0.22, 0.15, 'sine');
    } else if (type === 'success') {
      tone(523.25, 0, 0.12, 0.16, 'triangle');
      tone(659.25, 0.08, 0.14, 0.16, 'triangle');
      tone(783.99, 0.16, 0.16, 0.16, 'sine');
      tone(1046.5, 0.24, 0.34, 0.18, 'sine');
    } else if (type === 'spark') {
      tone(783.99, 0, 0.08, 0.1, 'sine');
      tone(1174.66, 0.05, 0.14, 0.1, 'sine');
    }
  }
}

export const soundscape = new CampusSoundscapeEngine();

export function useSoundscape() {
  const [state, setState] = useState<SoundscapeSnapshot>(() => soundscape.getSnapshot());

  useEffect(() => {
    return soundscape.subscribe(setState);
  }, []);

  return {
    ...state,
    toggleMusic: () => soundscape.toggleMusic(),
    startMusic: () => soundscape.startMusic(),
    stopMusic: () => soundscape.stopMusic(),
    toggleSfx: () => soundscape.toggleSfx(),
    playSfx: (type: UiSfxType) => soundscape.playSfx(type),
    setVolume: (v: number) => soundscape.setVolume(v)
  };
}

let lastClickSfxAt = 0;

export function triggerCelebrationConfetti() {
  soundscape.playSfx('success');
  if (typeof window === 'undefined') return;
  try {
    confetti({
      particleCount: 70,
      spread: 75,
      origin: { y: 0.65 },
      colors: ['#f59e0b', '#2563eb', '#10b981', '#ffffff', '#fbbf24'],
      disableForReducedMotion: false
    });
  } catch {}
}

export function triggerClickCelebration(clientX?: number, clientY?: number) {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  if (now - lastClickSfxAt > 110) {
    lastClickSfxAt = now;
    soundscape.playSfx('spark');
  }
  const hasCoords = typeof clientX === 'number' && typeof clientY === 'number' && (clientX > 0 || clientY > 0);
  const x = hasCoords && window.innerWidth > 0 ? Math.min(0.98, Math.max(0.02, clientX / window.innerWidth)) : 0.5;
  const y = hasCoords && window.innerHeight > 0 ? Math.min(0.98, Math.max(0.02, clientY / window.innerHeight)) : 0.6;
  try {
    confetti({
      particleCount: 28,
      spread: 64,
      startVelocity: 28,
      ticks: 110,
      scalar: 0.85,
      origin: { x, y },
      colors: ['#f59e0b', '#2563eb', '#10b981', '#ffffff', '#fbbf24'],
      disableForReducedMotion: false
    });
  } catch {}
}
