import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipForward,
  Sparkles,
  BookOpen,
  FileSpreadsheet,
  MessageSquare,
  Smartphone,
  Music
} from 'lucide-react';
import { useSoundscape, triggerCelebrationConfetti } from '../../services/soundscape';

interface VideoChapter {
  id: number;
  title: string;
  headline: string;
  caption: string;
  accent: string;
  badgeText: string;
}

const CHAPTERS: VideoChapter[] = [
  {
    id: 0,
    title: '01. Smart CBT Studio',
    headline: 'Timed Objective Examinations with Instant Grading',
    caption: 'Students take synchronized timed tests with live recovery, auto-numbering, and verified instant scripts.',
    accent: '#fbbf24',
    badgeText: 'Computer-Based Testing'
  },
  {
    id: 1,
    title: '02. Live Broadsheet Sync',
    headline: 'Zero-Lag CA Scores & 2-Page Report Slips',
    caption: 'Every 1st CA, 2nd CA, and Exam mark entered by teachers flows straight into class broadsheets and official slips.',
    accent: '#38bdf8',
    badgeText: 'Academic Broadsheet'
  },
  {
    id: 2,
    title: '03. WhatsApp Campus Chat',
    headline: 'Real-Time Voice Notes, Alerts & Class Rooms',
    caption: 'Chat across faculty rooms, class groups, and direct messages with instant pop-up notifications and blue ticks.',
    accent: '#34d399',
    badgeText: 'Campus Messaging'
  },
  {
    id: 3,
    title: '04. Ready on Every Phone',
    headline: 'Install on iPhone, Android, and Desktop',
    caption: 'Lightning-fast launch directly from your home screen with offline resilience and real-time cloud backup.',
    accent: '#f472b6',
    badgeText: 'Mobile App Experience'
  }
];

const CHAPTER_DURATION_MS = 6800;

export const CampusVideoShowcase: React.FC<{ schoolName?: string }> = ({
  schoolName = "Honey's World High School"
}) => {
  const { musicPlaying, sfxEnabled, toggleMusic, startMusic, toggleSfx, playSfx } = useSoundscape();
  const [isPlayingVideo, setIsPlayingVideo] = useState(true);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [progressPct, setProgressPct] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const elapsedRef = useRef(0);
  const lastFrameRef = useRef<number>(0);

  // Respect user reduced motion setting for default autoplay
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setIsPlayingVideo(false);
    }
  }, []);

  // 60fps Interactive Video Canvas Engine
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const particles = Array.from({ length: 34 }, (_, i) => ({
      x: (i * 97) % 960,
      y: (i * 53) % 420,
      vx: ((i % 5) - 2) * 0.28 + 0.15,
      vy: ((i % 3) - 1) * 0.22 - 0.1,
      r: 1.5 + (i % 4) * 1.1,
      alpha: 0.25 + (i % 5) * 0.12
    }));

    const drawScene = (now: number) => {
      if (!lastFrameRef.current) lastFrameRef.current = now;
      const dt = Math.min(60, now - lastFrameRef.current);
      lastFrameRef.current = now;

      if (isPlayingVideo) {
        elapsedRef.current += dt;
        const pct = (elapsedRef.current / CHAPTER_DURATION_MS) * 100;
        if (pct >= 100) {
          elapsedRef.current = 0;
          setChapterIndex(prev => (prev + 1) % CHAPTERS.length);
          setProgressPct(0);
        } else {
          setProgressPct(pct);
        }
      }

      const w = canvas.width;
      const h = canvas.height;
      const t = now * 0.001;
      const chapter = CHAPTERS[chapterIndex];

      // Deep cinematic gradient backdrop
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#091124');
      grad.addColorStop(0.55, '#0f172a');
      grad.addColorStop(1, '#172554');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Subtle animated perspective grid lines
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 1;
      const gridShift = (t * 22) % 48;
      for (let gx = -48; gx < w + 48; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx + gridShift, 0);
        ctx.lineTo(gx + gridShift - 40, h);
        ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 44) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Soft glowing aura orbit
      const auraX = w * 0.72 + Math.cos(t * 0.8) * 32;
      const auraY = h * 0.45 + Math.sin(t * 1.1) * 24;
      const radial = ctx.createRadialGradient(auraX, auraY, 10, auraX, auraY, 210);
      radial.addColorStop(0, `${chapter.accent}38`);
      radial.addColorStop(1, 'rgba(15, 23, 42, 0)');
      ctx.fillStyle = radial;
      ctx.beginPath();
      ctx.arc(auraX, auraY, 210, 0, Math.PI * 2);
      ctx.fill();

      // Floating motion particles
      particles.forEach((p, idx) => {
        if (isPlayingVideo) {
          p.x = (p.x + p.vx + w) % w;
          p.y = (p.y + p.vy + h) % h;
        }
        ctx.fillStyle = idx % 3 === 0 ? chapter.accent : '#93c5fd';
        ctx.globalAlpha = p.alpha * (0.65 + 0.35 * Math.sin(t * 2 + idx));
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;

      // Scene-specific motion graphics on right visual stage
      const stageX = w * 0.56;
      const stageY = h * 0.14;
      const stageW = w * 0.38;
      const stageH = h * 0.72;

      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.strokeStyle = `${chapter.accent}55`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(stageX, stageY, stageW, stageH, 18);
      ctx.fill();
      ctx.stroke();

      if (chapterIndex === 0) {
        // Scene 1: Animated CBT Question Card & Timer Ring
        const bars = [0.85, 0.65, 0.92, 0.58];
        bars.forEach((ratio, idx) => {
          const yPos = stageY + 46 + idx * 52;
          const active = Math.floor(t * 1.2) % 4 === idx;
          ctx.fillStyle = active ? 'rgba(251, 191, 36, 0.22)' : 'rgba(255, 255, 255, 0.06)';
          ctx.strokeStyle = active ? '#fbbf24' : 'rgba(255, 255, 255, 0.12)';
          ctx.beginPath();
          ctx.roundRect(stageX + 22, yPos, stageW - 44, 36, 10);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = active ? '#fbbf24' : '#94a3b8';
          ctx.fillRect(stageX + 36, yPos + 14, (stageW - 92) * ratio, 7);
        });
      } else if (chapterIndex === 1) {
        // Scene 2: Animated Rising Academic Broadsheet Chart
        const scores = [0.68, 0.82, 0.76, 0.94, 0.88, 0.91];
        scores.forEach((val, idx) => {
          const anim = 0.65 + 0.35 * Math.abs(Math.sin(t * 1.4 + idx * 0.6));
          const barH = (stageH - 85) * val * anim;
          const bx = stageX + 34 + idx * ((stageW - 68) / scores.length);
          const by = stageY + stageH - 36 - barH;
          ctx.fillStyle = idx === 3 ? '#fbbf24' : '#38bdf8';
          ctx.beginPath();
          ctx.roundRect(bx, by, 24, barH, [6, 6, 0, 0]);
          ctx.fill();
        });
      } else if (chapterIndex === 2) {
        // Scene 3: Animated WhatsApp Chat Bubbles + Waveform
        [0, 1, 2].forEach((bIdx) => {
          const fromRight = bIdx % 2 === 1;
          const floatOffset = Math.sin(t * 2 + bIdx) * 4;
          const bx = fromRight ? stageX + stageW * 0.25 : stageX + 24;
          const by = stageY + 42 + bIdx * 68 + floatOffset;
          const bw = stageW * 0.66;
          ctx.fillStyle = fromRight ? '#059669' : '#1e293b';
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, 46, 12);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.75)';
          ctx.fillRect(bx + 14, by + 15, bw * 0.62, 6);
          ctx.fillStyle = 'rgba(255,255,255,0.4)';
          ctx.fillRect(bx + 14, by + 27, bw * 0.42, 5);
        });
      } else {
        // Scene 4: Animated Mobile & Audio Resonance Rings
        const cx = stageX + stageW / 2;
        const cy = stageY + stageH / 2;
        for (let r = 1; r <= 4; r++) {
          const pulse = ((t * 32 + r * 26) % 105) + 22;
          ctx.strokeStyle = `rgba(244, 114, 182, ${Math.max(0.05, 1 - pulse / 128)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(cx, cy, pulse, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.roundRect(cx - 26, cy - 42, 52, 84, 10);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.roundRect(cx - 21, cy - 34, 42, 64, 6);
        ctx.fill();
      }
      ctx.restore();

      // Audio Visualizer Spectrum Bars along bottom edge of stage
      const barCount = 26;
      const barStartX = 28;
      for (let i = 0; i < barCount; i++) {
        const amp = musicPlaying
          ? 6 + Math.abs(Math.sin(t * 6.5 + i * 0.55)) * 20
          : isPlayingVideo
          ? 4 + Math.abs(Math.sin(t * 2.4 + i * 0.4)) * 8
          : 4;
        ctx.fillStyle = i % 2 === 0 ? chapter.accent : 'rgba(255,255,255,0.45)';
        ctx.beginPath();
        ctx.roundRect(barStartX + i * 11, h - 18 - amp, 6, amp, 3);
        ctx.fill();
      }

      rafId = requestAnimationFrame(drawScene);
    };

    rafId = requestAnimationFrame(drawScene);
    return () => cancelAnimationFrame(rafId);
  }, [chapterIndex, isPlayingVideo, musicPlaying]);

  const activeChapter = CHAPTERS[chapterIndex];

  const handleSelectChapter = (idx: number) => {
    elapsedRef.current = 0;
    setProgressPct(0);
    setChapterIndex(idx);
    playSfx('portal');
  };

  const handleWatchWithMusic = () => {
    setIsPlayingVideo(true);
    if (!musicPlaying) {
      startMusic();
    } else {
      playSfx('portal');
    }
  };

  const ChapterIcon =
    chapterIndex === 0
      ? BookOpen
      : chapterIndex === 1
      ? FileSpreadsheet
      : chapterIndex === 2
      ? MessageSquare
      : Smartphone;

  return (
    <section
      aria-label="Interactive Campus Video Showcase"
      className="bg-slate-950 rounded-2xl border border-slate-800 shadow-xl overflow-hidden text-white"
    >
      {/* Video Theater Viewport */}
      <div className="relative min-h-[300px] sm:min-h-[340px] flex flex-col justify-between overflow-hidden">
        <canvas
          ref={canvasRef}
          width={960}
          height={420}
          className="absolute inset-0 w-full h-full object-cover"
        />

        {/* Top Bar inside Video Frame */}
        <div className="relative z-10 px-5 sm:px-7 pt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-300 font-semibold">
            <ChapterIcon className="w-4 h-4 shrink-0" />
            <span>{schoolName}</span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span className="text-slate-300">{activeChapter.badgeText}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                toggleMusic();
              }}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                musicPlaying
                  ? 'bg-amber-400 text-slate-950 border-amber-300'
                  : 'bg-slate-900/80 hover:bg-slate-800 text-slate-200 border-slate-700'
              }`}
              title="Toggle ambient background campus music"
            >
              <Music className="w-3.5 h-3.5 shrink-0" />
              <span>{musicPlaying ? 'Music Playing' : 'Play Music'}</span>
              {musicPlaying && (
                <span className="inline-flex items-end gap-0.5 h-3" aria-hidden="true">
                  <span className="w-0.5 h-full bg-slate-950 animate-eq-1 rounded-xs" />
                  <span className="w-0.5 h-full bg-slate-950 animate-eq-2 rounded-xs" />
                  <span className="w-0.5 h-full bg-slate-950 animate-eq-3 rounded-xs" />
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                toggleSfx();
              }}
              className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-200 border border-slate-700 cursor-pointer"
              title={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
              aria-label={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
            >
              {sfxEnabled ? <Volume2 className="w-4 h-4 text-amber-300" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
            </button>
          </div>
        </div>

        {/* Left Story Caption Overlay */}
        <div className="relative z-10 px-5 sm:px-7 py-6 max-w-xl">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeChapter.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.32 }}
              className="space-y-3"
            >
              <h2 className="text-xl sm:text-3xl font-extrabold tracking-tight text-white leading-tight">
                {activeChapter.headline}
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-md">
                {activeChapter.caption}
              </p>
            </motion.div>
          </AnimatePresence>

          <div className="flex flex-wrap items-center gap-2.5 mt-5">
            <button
              type="button"
              onClick={() => {
                playSfx('click');
                setIsPlayingVideo(p => !p);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white text-slate-950 hover:bg-amber-300 text-xs font-bold transition-colors cursor-pointer"
            >
              {isPlayingVideo ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isPlayingVideo ? 'Pause Reel' : 'Play Reel'}</span>
            </button>

            {!musicPlaying && (
              <button
                type="button"
                onClick={handleWatchWithMusic}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-600 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5 text-amber-300" />
                <span>Start Sound Experience</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => triggerCelebrationConfetti()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-amber-300 border border-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              title="Trigger celebration sparkle and chime"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Celebrate</span>
            </button>
          </div>
        </div>

        {/* Bottom Scrubber Progress Bar */}
        <div className="relative z-10 px-5 sm:px-7 pb-4 space-y-2.5">
          <div className="w-full h-1.5 bg-slate-800/90 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-[width] duration-75"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 overflow-x-auto pb-0.5">
            <div className="flex items-center gap-1.5">
              {CHAPTERS.map((chap, idx) => (
                <button
                  key={chap.id}
                  type="button"
                  onClick={() => handleSelectChapter(idx)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    chapterIndex === idx
                      ? 'bg-amber-400 text-slate-950 font-bold'
                      : 'bg-slate-900/75 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {chap.title}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => handleSelectChapter((chapterIndex + 1) % CHAPTERS.length)}
              className="p-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-300 cursor-pointer shrink-0"
              title="Next Chapter"
              aria-label="Next Chapter"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
