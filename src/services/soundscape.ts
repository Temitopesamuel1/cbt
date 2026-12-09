import { useEffect, useState } from 'react';
import confetti from 'canvas-confetti';
import { BuiltInMusicPresetKey, MusicTrack, SchoolSettings } from '../types/cbt';

export type UiSfxType = 'click' | 'portal' | 'success' | 'spark';

export const BUILT_IN_MUSIC_TRACKS: MusicTrack[] = [
  {
    id: 'royal_anthem',
    title: 'Royal Academic Anthem',
    artist: 'Campus Studio Synth',
    sourceType: 'preset',
    presetKey: 'royal_anthem'
  },
  {
    id: 'scholar_piano',
    title: 'Scholar Grand Piano',
    artist: 'Campus Studio Keys',
    sourceType: 'preset',
    presetKey: 'scholar_piano'
  },
  {
    id: 'bright_marimba',
    title: 'Sunshine Marimba Groove',
    artist: 'Campus Studio Rhythm',
    sourceType: 'preset',
    presetKey: 'bright_marimba'
  },
  {
    id: 'victory_strings',
    title: 'Champions Victory Strings',
    artist: 'Campus Studio Ensemble',
    sourceType: 'preset',
    presetKey: 'victory_strings'
  }
];

interface SoundscapeSnapshot {
  musicPlaying: boolean;
  sfxEnabled: boolean;
  volume: number;
  activeTrackId: string;
  activeTrackTitle: string;
  musicEnabledByAdmin: boolean;
}

const SFX_STORAGE_KEY = 'hws_ui_sfx_enabled';
const MUSIC_PAUSED_STORAGE_KEY = 'hws_bg_music_paused';

interface ChordBar {
  bass: number;
  pad: number[];
  arp: number[];
}

const PRESET_CONFIGS: Record<
  BuiltInMusicPresetKey,
  {
    stepMs: number;
    padWave: OscillatorType;
    leadWave: OscillatorType;
    bassWave: OscillatorType;
    chords: ChordBar[];
  }
> = {
  royal_anthem: {
    stepMs: 360,
    padWave: 'triangle',
    leadWave: 'sine',
    bassWave: 'triangle',
    chords: [
      { bass: 130.81, pad: [261.63, 329.63, 392.0, 493.88], arp: [523.25, 587.33, 659.25, 783.99] },
      { bass: 110.0, pad: [220.0, 261.63, 329.63, 493.88], arp: [493.88, 523.25, 659.25, 783.99] },
      { bass: 174.61, pad: [261.63, 349.23, 440.0, 523.25], arp: [523.25, 659.25, 698.46, 880.0] },
      { bass: 196.0, pad: [246.94, 293.66, 392.0, 440.0], arp: [587.33, 659.25, 783.99, 987.77] }
    ]
  },
  scholar_piano: {
    stepMs: 420,
    padWave: 'sine',
    leadWave: 'triangle',
    bassWave: 'sine',
    chords: [
      { bass: 146.83, pad: [293.66, 369.99, 440.0, 554.37], arp: [587.33, 739.99, 880.0, 1108.73] },
      { bass: 123.47, pad: [246.94, 293.66, 369.99, 493.88], arp: [493.88, 587.33, 739.99, 987.77] },
      { bass: 196.0, pad: [246.94, 293.66, 392.0, 493.88], arp: [587.33, 783.99, 880.0, 987.77] },
      { bass: 110.0, pad: [220.0, 277.18, 329.63, 440.0], arp: [554.37, 659.25, 880.0, 1108.73] }
    ]
  },
  bright_marimba: {
    stepMs: 300,
    padWave: 'triangle',
    leadWave: 'sine',
    bassWave: 'triangle',
    chords: [
      { bass: 130.81, pad: [261.63, 329.63, 392.0], arp: [523.25, 659.25, 783.99, 1046.5] },
      { bass: 174.61, pad: [349.23, 440.0, 523.25], arp: [698.46, 880.0, 1046.5, 880.0] },
      { bass: 196.0, pad: [392.0, 493.88, 587.33], arp: [783.99, 987.77, 1174.66, 987.77] },
      { bass: 130.81, pad: [261.63, 329.63, 392.0], arp: [659.25, 783.99, 1046.5, 783.99] }
    ]
  },
  victory_strings: {
    stepMs: 380,
    padWave: 'sawtooth',
    leadWave: 'triangle',
    bassWave: 'triangle',
    chords: [
      { bass: 146.83, pad: [293.66, 349.23, 440.0, 523.25], arp: [587.33, 698.46, 880.0, 1046.5] },
      { bass: 116.54, pad: [233.08, 293.66, 349.23, 466.16], arp: [466.16, 587.33, 698.46, 932.33] },
      { bass: 130.81, pad: [261.63, 329.63, 392.0, 523.25], arp: [523.25, 659.25, 783.99, 1046.5] },
      { bass: 164.81, pad: [329.63, 440.0, 493.88, 659.25], arp: [659.25, 880.0, 987.77, 1174.66] }
    ]
  }
};

class CampusSoundscapeEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private musicTimer: number | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private currentAudioSrc = '';
  private step = 0;
  private musicPlaying = false;
  private userPaused = false;
  private sfxEnabled = true;
  private volume = 0.85;
  private musicEnabledByAdmin = true;
  private availableTracks: MusicTrack[] = [...BUILT_IN_MUSIC_TRACKS];
  private activeTrack: MusicTrack = BUILT_IN_MUSIC_TRACKS[0];
  private lastConfigSignature = '';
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
      lowPass.frequency.value = 6500;
      lowPass.Q.value = 0.6;

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.setValueAtTime(-16, this.ctx.currentTime);
      this.compressor.knee.setValueAtTime(18, this.ctx.currentTime);
      this.compressor.ratio.setValueAtTime(4, this.ctx.currentTime);
      this.compressor.attack.setValueAtTime(0.004, this.ctx.currentTime);
      this.compressor.release.setValueAtTime(0.18, this.ctx.currentTime);

      this.musicGain.connect(this.masterGain);
      this.masterGain.connect(lowPass);
      lowPass.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private ensureAudioElement(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.loop = true;
      this.audioEl.preload = 'auto';
      this.audioEl.volume = Math.min(1, Math.max(0, this.volume));
      this.audioEl.addEventListener('error', () => {
        // Fallback gracefully to built-in studio anthem if an external audio URL cannot load
        if (this.activeTrack.sourceType !== 'preset' && this.musicPlaying && !this.userPaused) {
          this.stopExternalAudioElement();
          this.activeTrack = BUILT_IN_MUSIC_TRACKS[0];
          this.startSynthLoop();
          this.emit();
        }
      });
    }
    return this.audioEl;
  }

  private stopExternalAudioElement() {
    if (this.audioEl) {
      try {
        this.audioEl.pause();
      } catch {}
    }
  }

  private clearSynthLoop() {
    if (this.musicTimer !== null) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private getActivePresetKey(): BuiltInMusicPresetKey {
    if (this.activeTrack.sourceType === 'preset' && this.activeTrack.presetKey) {
      return this.activeTrack.presetKey;
    }
    return 'royal_anthem';
  }

  private startSynthLoop() {
    this.clearSynthLoop();
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (this.musicGain) {
      this.musicGain.gain.cancelScheduledValues(ctx.currentTime);
      this.musicGain.gain.setTargetAtTime(1, ctx.currentTime, 0.04);
    }
    const preset = PRESET_CONFIGS[this.getActivePresetKey()] || PRESET_CONFIGS.royal_anthem;
    if (ctx.state === 'suspended') {
      this.attachAutoUnlock();
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running' && this.musicPlaying && !this.userPaused && this.activeTrack.sourceType === 'preset') {
            this.detachAutoUnlock();
            this.scheduleBeat();
          }
        })
        .catch(() => {});
    } else {
      this.scheduleBeat();
    }

    this.musicTimer = window.setInterval(() => {
      this.scheduleBeat();
    }, preset.stepMs);
  }

  private startAudioUrlPlayback(url: string) {
    this.clearSynthLoop();
    const audio = this.ensureAudioElement();
    if (!audio || !url) {
      this.startSynthLoop();
      return;
    }
    if (this.currentAudioSrc !== url) {
      audio.src = url;
      this.currentAudioSrc = url;
    }
    audio.volume = Math.min(1, Math.max(0, this.volume));
    audio.play().catch(() => {
      this.attachAutoUnlock();
    });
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
    if (this.activeTrack.sourceType !== 'preset' && this.activeTrack.url) {
      const audio = this.ensureAudioElement();
      if (audio) {
        audio.volume = Math.min(1, Math.max(0, this.volume));
        audio
          .play()
          .then(() => {
            this.detachAutoUnlock();
          })
          .catch(() => {});
      }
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
    if (!this.userPaused && this.musicEnabledByAdmin) {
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
      volume: this.volume,
      activeTrackId: this.activeTrack.id,
      activeTrackTitle: this.activeTrack.title,
      musicEnabledByAdmin: this.musicEnabledByAdmin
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
    this.volume = Math.max(0.05, Math.min(1, nextVol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
    if (this.audioEl) {
      this.audioEl.volume = Math.min(1, Math.max(0, this.volume));
    }
    this.emit();
  }

  applySchoolMusicConfig(settings: SchoolSettings) {
    const customTracks = Array.isArray(settings.customMusicTracks) ? settings.customMusicTracks : [];
    this.availableTracks = [...BUILT_IN_MUSIC_TRACKS, ...customTracks];

    const targetEnabled = settings.musicEnabled ?? true;
    const targetVolume =
      typeof settings.musicVolume === 'number' && !Number.isNaN(settings.musicVolume)
        ? Math.min(1, Math.max(0.05, settings.musicVolume))
        : 0.85;
    const targetTrackId = settings.activeMusicTrackId || BUILT_IN_MUSIC_TRACKS[0].id;
    const resolvedTrack =
      this.availableTracks.find(t => t.id === targetTrackId) || BUILT_IN_MUSIC_TRACKS[0];

    const nextSig = `${targetEnabled}|${targetVolume.toFixed(2)}|${resolvedTrack.id}|${resolvedTrack.url || ''}`;
    if (nextSig === this.lastConfigSignature) {
      return;
    }
    const hadPreviousConfig = this.lastConfigSignature !== '';
    this.lastConfigSignature = nextSig;

    this.musicEnabledByAdmin = targetEnabled;
    this.volume = targetVolume;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
    if (this.audioEl) {
      this.audioEl.volume = Math.min(1, Math.max(0, this.volume));
    }

    const trackChanged =
      this.activeTrack.id !== resolvedTrack.id ||
      (this.activeTrack.url || '') !== (resolvedTrack.url || '');
    this.activeTrack = resolvedTrack;

    if (!targetEnabled) {
      this.stopMusic(false);
      return;
    }

    // If Admin explicitly pushed a new track or re-enabled music across devices, unpause and start immediately
    if (hadPreviousConfig) {
      this.userPaused = false;
      try {
        localStorage.setItem(MUSIC_PAUSED_STORAGE_KEY, 'false');
      } catch {}
    }

    if (!this.userPaused) {
      if (!this.musicPlaying || trackChanged) {
        this.startMusic(false);
      } else {
        this.emit();
      }
    } else {
      this.emit();
    }
  }

  previewTrack(track: MusicTrack, volumeOverride?: number) {
    if (typeof volumeOverride === 'number' && !Number.isNaN(volumeOverride)) {
      this.volume = Math.max(0.05, Math.min(1, volumeOverride));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
      }
    }
    this.userPaused = false;
    try {
      localStorage.setItem(MUSIC_PAUSED_STORAGE_KEY, 'false');
    } catch {}
    this.activeTrack = track;
    this.step = 0;
    this.startMusic(true);
  }

  stopPreview() {
    this.stopMusic(true);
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

    // Subtle acoustic attenuation on harsher sawtooth waves
    const normalizedPeak = type === 'sawtooth' ? peakGain * 0.48 : peakGain;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(normalizedPeak, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.musicGain);

    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  private scheduleBeat() {
    if (!this.musicPlaying || this.userPaused || this.activeTrack.sourceType !== 'preset') return;
    if (!this.ctx || this.ctx.state !== 'running') {
      this.attachAutoUnlock();
      return;
    }

    const preset = PRESET_CONFIGS[this.getActivePresetKey()] || PRESET_CONFIGS.royal_anthem;
    const chordProgression = preset.chords;

    const chordIndex = Math.floor(this.step / 8) % chordProgression.length;
    const beatInBar = this.step % 8;
    const chord = chordProgression[chordIndex];

    // Rich warm bass + chord pad on beat 0 and gentle pulse on beat 4
    if (beatInBar === 0) {
      this.playMusicNote(chord.bass, 2.7, 0.34, preset.bassWave);
      chord.pad.forEach((f, idx) => {
        this.playMusicNote(f, 2.4, 0.14, preset.padWave, idx * 0.03);
      });
    } else if (beatInBar === 4) {
      this.playMusicNote(chord.bass * 1.5, 1.3, 0.22, preset.bassWave);
    }

    // Crisp rhythmic melody line across beats
    if (beatInBar % 2 === 0 || beatInBar === 5) {
      const noteFreq = chord.arp[beatInBar % chord.arp.length];
      this.playMusicNote(noteFreq, 0.56, 0.22, preset.leadWave);
    }

    // Bright harmonic sparkle accent on beat 6
    if (beatInBar === 6) {
      const sparkle = chord.arp[(this.step + 1) % chord.arp.length] * 1.5;
      if (sparkle < 1600) {
        this.playMusicNote(sparkle, 0.42, 0.14, 'sine');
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

    this.musicPlaying = true;
    this.emit();

    if (this.activeTrack.sourceType !== 'preset' && this.activeTrack.url) {
      this.startAudioUrlPlayback(this.activeTrack.url);
    } else {
      this.stopExternalAudioElement();
      this.startSynthLoop();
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
    this.stopExternalAudioElement();
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.musicGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
    this.clearSynthLoop();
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
      tone(587.33, 0, 0.06, 0.24, 'triangle');
      tone(880, 0.03, 0.07, 0.18, 'sine');
    } else if (type === 'portal') {
      tone(523.25, 0, 0.12, 0.26, 'triangle');
      tone(659.25, 0.07, 0.14, 0.26, 'sine');
      tone(783.99, 0.14, 0.22, 0.28, 'sine');
    } else if (type === 'success') {
      tone(523.25, 0, 0.12, 0.28, 'triangle');
      tone(659.25, 0.08, 0.14, 0.28, 'triangle');
      tone(783.99, 0.16, 0.16, 0.3, 'sine');
      tone(1046.5, 0.24, 0.34, 0.34, 'sine');
    } else if (type === 'spark') {
      tone(783.99, 0, 0.08, 0.22, 'sine');
      tone(1174.66, 0.05, 0.14, 0.22, 'sine');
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
    setVolume: (v: number) => soundscape.setVolume(v),
    previewTrack: (track: MusicTrack, volumeOverride?: number) => soundscape.previewTrack(track, volumeOverride),
    stopPreview: () => soundscape.stopPreview()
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
