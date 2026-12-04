import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Volume2,
  VolumeX,
  SkipForward,
  BookOpen,
  FileSpreadsheet,
  MessageSquare,
  Smartphone,
  Music
} from 'lucide-react';
import { useSoundscape } from '../../services/soundscape';
import { CAMPUS_PHOTO_SCENES, CampusMotionVideo } from './CampusPhotoBackdrop';

const CHAPTER_DURATION_MS = 6800;

export const CampusVideoShowcase: React.FC<{ schoolName?: string }> = ({
  schoolName = "Honey's World High School"
}) => {
  const { musicPlaying, sfxEnabled, toggleMusic, toggleSfx, playSfx } = useSoundscape();
  const [chapterIndex, setChapterIndex] = useState(0);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });

  // Continuous automatic chapter progression (never pauses)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setChapterIndex((prev) => (prev + 1) % CAMPUS_PHOTO_SCENES.length);
    }, CHAPTER_DURATION_MS);
    return () => window.clearInterval(timer);
  }, []);

  const activeScene = CAMPUS_PHOTO_SCENES[chapterIndex];

  const handleSelectChapter = (idx: number) => {
    setChapterIndex(idx);
    playSfx('portal');
  };

  const ChapterIcon =
    chapterIndex === 0
      ? Smartphone
      : chapterIndex === 1
      ? BookOpen
      : chapterIndex === 2
      ? FileSpreadsheet
      : MessageSquare;

  return (
    <section
      aria-label="Interactive Campus Video Showcase"
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 10;
        const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 8;
        setTilt({ x: -nx, y: -ny });
      }}
      onPointerLeave={() => setTilt({ x: 0, y: 0 })}
      className="bg-slate-950 rounded-2xl border border-slate-800 shadow-xl overflow-hidden text-white"
    >
      <div className="relative min-h-[340px] sm:min-h-[390px] flex flex-col justify-between overflow-hidden">
        {/* Continuous Real-Campus Video Layer */}
        <div
          className="pointer-events-none absolute inset-0 transition-transform duration-300 ease-out will-change-transform"
          style={{
            transform: `translate3d(${tilt.x}px, ${tilt.y}px, 0) scale(1.03)`
          }}
        >
          <CampusMotionVideo activeIndex={chapterIndex} chapterDurationMs={CHAPTER_DURATION_MS} />
        </div>

        {/* Contrast-preserving cinematic overlay scrim */}
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-slate-950/92 via-slate-950/72 to-slate-950/35"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-slate-950/95 via-slate-950/55 to-transparent"
          aria-hidden="true"
        />

        {/* Top Bar inside Showcase */}
        <div className="relative z-10 px-5 sm:px-7 pt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-amber-300 font-semibold drop-shadow-xs">
            <ChapterIcon className="w-4 h-4 shrink-0" />
            <span>{schoolName}</span>
            <span aria-hidden="true" className="text-slate-400">·</span>
            <span className="text-slate-100">{activeScene.badgeText}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => toggleMusic()}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer backdrop-blur-md ${
                musicPlaying
                  ? 'bg-amber-400 text-slate-950 border-amber-300'
                  : 'bg-slate-900/80 hover:bg-slate-800 text-slate-100 border-slate-700'
              }`}
              title={musicPlaying ? 'Pause automatic campus soundtrack' : 'Resume campus soundtrack'}
            >
              <Music className="w-3.5 h-3.5 shrink-0" />
              <span>{musicPlaying ? 'Pause Music' : 'Play Music'}</span>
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
              onClick={() => toggleSfx()}
              className="p-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 text-slate-100 border border-slate-700 cursor-pointer backdrop-blur-md"
              title={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
              aria-label={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
            >
              {sfxEnabled ? <Volume2 className="w-4 h-4 text-amber-300" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
            </button>
          </div>
        </div>

        {/* Left Editorial Caption & Live Scene Preview Thumbnails */}
        <div className="relative z-10 px-5 sm:px-7 py-6 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="max-w-xl">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeScene.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.32 }}
                className="space-y-3"
              >
                <h2 className="text-xl sm:text-3xl font-extrabold tracking-tight text-white leading-tight text-balance">
                  {activeScene.headline}
                </h2>
                <p className="text-xs sm:text-sm text-slate-200 leading-relaxed max-w-md">
                  {activeScene.caption}
                </p>
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Interactive Scene Thumbnail Strip */}
          <div className="grid grid-cols-4 gap-2 sm:w-80 shrink-0">
            {CAMPUS_PHOTO_SCENES.map((scene, idx) => (
              <motion.button
                key={scene.id}
                type="button"
                whileHover={{ y: -3, scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                onClick={() => handleSelectChapter(idx)}
                className={`relative aspect-video rounded-lg overflow-hidden border-2 transition-all cursor-pointer ${
                  idx === chapterIndex
                    ? 'border-amber-400 shadow-lg ring-2 ring-amber-400/40'
                    : 'border-white/25 opacity-75 hover:opacity-100'
                }`}
                title={scene.label}
              >
                <img
                  src={scene.src}
                  alt={scene.label}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </motion.button>
            ))}
          </div>
        </div>

        {/* Bottom Scene Switcher (No playtime bar or seconds counter) */}
        <div className="relative z-10 px-5 sm:px-7 pb-4">
          <div className="flex items-center justify-between gap-2 overflow-x-auto pb-0.5">
            <div className="flex items-center gap-1.5">
              {CAMPUS_PHOTO_SCENES.map((scene, idx) => (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() => handleSelectChapter(idx)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    chapterIndex === idx
                      ? 'bg-amber-400 text-slate-950 font-bold'
                      : 'bg-slate-950/75 text-slate-200 hover:bg-slate-800 border border-white/10'
                  }`}
                >
                  {scene.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => handleSelectChapter((chapterIndex + 1) % CAMPUS_PHOTO_SCENES.length)}
              className="p-1.5 rounded-lg bg-slate-950/75 hover:bg-slate-800 text-slate-200 border border-white/10 cursor-pointer shrink-0"
              title="Next Scene"
              aria-label="Next Scene"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
