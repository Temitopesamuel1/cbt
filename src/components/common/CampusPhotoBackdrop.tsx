import React, { useEffect, useRef, useState } from 'react';
import campusStudentsWalking from '../../assets/images/campus_students_walking_1796369933695.jpg';
import cbtExamLabActivity from '../../assets/images/cbt_exam_lab_activity_1796369933621.jpg';
import libraryGroupStudying from '../../assets/images/library_group_studying_1796369932624.jpg';
import teacherStudentsCourtyard from '../../assets/images/teacher_students_courtyard_1796369932492.jpg';

export interface CampusPhotoScene {
  id: string;
  src: string;
  alt: string;
  label: string;
  headline: string;
  caption: string;
  badgeText: string;
  accent: string;
  motionFrom: { scale: number; x: number; y: number };
  motionTo: { scale: number; x: number; y: number };
}

export const CAMPUS_PHOTO_SCENES: CampusPhotoScene[] = [
  {
    id: 'campus-walk',
    src: campusStudentsWalking,
    alt: "Real Honey's World High School students walking and smiling together across campus",
    label: '01. Campus Walk',
    headline: 'Vibrant Campus Life & Digital Readiness',
    caption:
      'Students walk into examinations confident and prepared with mobile schedules, offline-safe CBT, and instant notifications.',
    badgeText: 'Campus Life',
    accent: '#fbbf24',
    motionFrom: { scale: 1.04, x: -0.02, y: 0 },
    motionTo: { scale: 1.15, x: 0.02, y: -0.018 }
  },
  {
    id: 'cbt-lab',
    src: cbtExamLabActivity,
    alt: 'Real high school students seated in the ICT computer lab taking a timed CBT examination with teacher supervision',
    label: '02. CBT Exam Lab',
    headline: 'Timed CBT Examinations with Live Supervision',
    caption:
      'Real-time invigilation, automatic question numbering, and server-backed timer recovery across computer labs and phones.',
    badgeText: 'CBT Examination Hall',
    accent: '#38bdf8',
    motionFrom: { scale: 1.06, x: 0.02, y: -0.012 },
    motionTo: { scale: 1.16, x: -0.02, y: 0.014 }
  },
  {
    id: 'library-study',
    src: libraryGroupStudying,
    alt: 'Students and a teacher collaborating around a library table with textbooks and laptops',
    label: '03. Library Study',
    headline: 'Collaborative Learning & Academic Broadsheets',
    caption:
      'Teachers mentor small cohorts while 1st CA, 2nd CA, and Exam scores flow automatically into clean 2-page report slips.',
    badgeText: 'Library & Study',
    accent: '#34d399',
    motionFrom: { scale: 1.05, x: -0.015, y: 0.015 },
    motionTo: { scale: 1.15, x: 0.02, y: -0.012 }
  },
  {
    id: 'courtyard-mentoring',
    src: teacherStudentsCourtyard,
    alt: 'Smiling teacher walking alongside two students in the courtyard reviewing notes on a tablet',
    label: '04. Teacher Mentoring',
    headline: 'Direct Faculty Guidance & Instant Campus Chat',
    caption:
      'Teachers and students stay connected across classes via WhatsApp-style messaging with lock-screen phone notifications.',
    badgeText: 'Faculty Mentorship',
    accent: '#f472b6',
    motionFrom: { scale: 1.04, x: 0.02, y: 0.01 },
    motionTo: { scale: 1.15, x: -0.02, y: -0.015 }
  }
];

interface CampusMotionVideoProps {
  activeIndex: number;
  chapterDurationMs?: number;
  className?: string;
}

interface FloatingParticle {
  x: number;
  y: number;
  r: number;
  speedX: number;
  speedY: number;
  alpha: number;
}

/**
 * Renders the campus photography scenes as a continuous animated HTML5 <video> stream
 * driven by a 30fps canvas cinema compositor (smooth dolly zoom, steadycam sway,
 * crossfade dissolves, sunlight sweep, and drifting ambient bokeh) with seamless fallback.
 */
export const CampusMotionVideo: React.FC<CampusMotionVideoProps> = ({
  activeIndex,
  chapterDurationMs = 6800,
  className = ''
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoStreamReady, setVideoStreamReady] = useState(false);

  const imagesRef = useRef<Array<HTMLImageElement | null>>([]);
  const currentIdxRef = useRef<number>(activeIndex % CAMPUS_PHOTO_SCENES.length);
  const prevIdxRef = useRef<number | null>(null);
  const sceneStartTimeRef = useRef<number>(performance.now());
  const transitionStartRef = useRef<number>(0);

  // Sync external chapter changes with smooth crossfade
  useEffect(() => {
    const normalized = ((activeIndex % CAMPUS_PHOTO_SCENES.length) + CAMPUS_PHOTO_SCENES.length) % CAMPUS_PHOTO_SCENES.length;
    if (normalized !== currentIdxRef.current) {
      prevIdxRef.current = currentIdxRef.current;
      currentIdxRef.current = normalized;
      transitionStartRef.current = performance.now();
      sceneStartTimeRef.current = performance.now();
    }
  }, [activeIndex]);

  // Preload campus scene assets into GPU-ready image elements
  useEffect(() => {
    imagesRef.current = CAMPUS_PHOTO_SCENES.map((scene) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = scene.src;
      return img;
    });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const width = 1280;
    const height = 720;
    canvas.width = width;
    canvas.height = height;

    const particles: FloatingParticle[] = Array.from({ length: 24 }, (_, idx) => ({
      x: ((idx * 173) % width),
      y: ((idx * 97) % height),
      r: 1.5 + (idx % 4) * 1.4,
      speedX: 0.18 + (idx % 3) * 0.12,
      speedY: -0.22 - (idx % 4) * 0.08,
      alpha: 0.14 + (idx % 5) * 0.05
    }));

    const drawSceneFrame = (
      sceneIdx: number,
      progress: number,
      nowMs: number,
      opacity: number
    ) => {
      const img = imagesRef.current[sceneIdx];
      const scene = CAMPUS_PHOTO_SCENES[sceneIdx];
      if (!img || !img.complete || img.naturalWidth === 0) {
        ctx.save();
        ctx.globalAlpha = opacity;
        const grad = ctx.createLinearGradient(0, 0, width, height);
        grad.addColorStop(0, '#0f172a');
        grad.addColorStop(1, '#1e3a8a');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
        return;
      }

      const t = Math.min(1, Math.max(0, progress));
      // Smooth eased progress + steadycam breathing sway
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const swayX = Math.sin(nowMs * 0.00085 + sceneIdx) * 0.008;
      const swayY = Math.cos(nowMs * 0.0007 + sceneIdx * 1.3) * 0.006;
      const swayRot = Math.sin(nowMs * 0.0005 + sceneIdx) * 0.005;

      const scale =
        scene.motionFrom.scale +
        (scene.motionTo.scale - scene.motionFrom.scale) * eased +
        Math.sin(nowMs * 0.0012) * 0.008;
      const offsetX =
        (scene.motionFrom.x + (scene.motionTo.x - scene.motionFrom.x) * eased + swayX) * width;
      const offsetY =
        (scene.motionFrom.y + (scene.motionTo.y - scene.motionFrom.y) * eased + swayY) * height;

      const imgAspect = img.naturalWidth / img.naturalHeight;
      const canvasAspect = width / height;
      let drawW = width;
      let drawH = height;
      if (imgAspect > canvasAspect) {
        drawH = height;
        drawW = height * imgAspect;
      } else {
        drawW = width;
        drawH = width / imgAspect;
      }

      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.translate(width / 2 + offsetX, height / 2 + offsetY);
      ctx.rotate(swayRot);
      ctx.scale(scale, scale);
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
    };

    let rafId = 0;
    let lastDraw = 0;
    const targetInterval = 1000 / 30;

    const renderFrame = (now: number) => {
      rafId = requestAnimationFrame(renderFrame);
      if (now - lastDraw < targetInterval) return;
      lastDraw = now;

      const currentIdx = currentIdxRef.current;
      const prevIdx = prevIdxRef.current;
      const elapsed = now - sceneStartTimeRef.current;
      const sceneProgress = Math.min(1, elapsed / chapterDurationMs);

      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, width, height);

      const transitionMs = 1150;
      const sinceTransition = now - transitionStartRef.current;

      if (prevIdx !== null && sinceTransition < transitionMs) {
        const blend = sinceTransition / transitionMs;
        const smoothBlend = blend * blend * (3 - 2 * blend);
        drawSceneFrame(prevIdx, 1, now, 1);
        drawSceneFrame(currentIdx, sceneProgress, now, smoothBlend);
      } else {
        prevIdxRef.current = null;
        drawSceneFrame(currentIdx, sceneProgress, now, 1);
      }

      // Warm moving golden campus sunlight sweep
      const sweepPos = ((now * 0.04) % (width * 1.8)) - width * 0.4;
      const sunGrad = ctx.createLinearGradient(sweepPos, 0, sweepPos + width * 0.55, height);
      sunGrad.addColorStop(0, 'rgba(251, 191, 36, 0)');
      sunGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.08)');
      sunGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sunGrad;
      ctx.fillRect(0, 0, width, height);

      // Gentle drifting ambient campus bokeh particles
      particles.forEach((p) => {
        p.x = (p.x + p.speedX + width) % width;
        p.y = (p.y + p.speedY + height) % height;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(254, 243, 199, ${p.alpha})`;
        ctx.fill();
      });
    };

    rafId = requestAnimationFrame(renderFrame);

    // Pipe live canvas video feed directly into <video autoPlay muted playsInline>
    const videoEl = videoRef.current;
    let stream: MediaStream | null = null;
    if (videoEl && typeof (canvas as unknown as { captureStream?: (fps?: number) => MediaStream }).captureStream === 'function') {
      try {
        stream = (canvas as unknown as { captureStream: (fps?: number) => MediaStream }).captureStream(30);
        videoEl.srcObject = stream;
        const playPromise = videoEl.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {});
        }
      } catch {
        setVideoStreamReady(false);
      }
    }

    return () => {
      cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      if (videoEl) {
        try {
          videoEl.srcObject = null;
        } catch {}
      }
    };
  }, [chapterDurationMs]);

  return (
    <div className={`pointer-events-none absolute inset-0 overflow-hidden bg-slate-950 select-none ${className}`}>
      <canvas
        ref={canvasRef}
        className="w-full h-full object-cover block"
        aria-hidden="true"
      />
      <video
        ref={videoRef}
        autoPlay
        muted
        loop
        playsInline
        disablePictureInPicture
        controls={false}
        onPlaying={() => setVideoStreamReady(true)}
        className={`pointer-events-none absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
          videoStreamReady ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden="true"
      />
    </div>
  );
};

interface CampusPhotoBackdropProps {
  variant?: 'light' | 'dark' | 'hero';
  activeIndex?: number;
  intervalMs?: number;
  showSceneSwitcher?: boolean;
  onSelectScene?: (index: number) => void;
}

export const CampusPhotoBackdrop: React.FC<CampusPhotoBackdropProps> = ({
  variant = 'light',
  activeIndex: controlledIndex,
  intervalMs = 6800,
  showSceneSwitcher = false,
  onSelectScene
}) => {
  const [internalIndex, setInternalIndex] = useState(0);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });

  const currentIndex =
    typeof controlledIndex === 'number'
      ? controlledIndex % CAMPUS_PHOTO_SCENES.length
      : internalIndex;

  useEffect(() => {
    if (typeof controlledIndex === 'number') return;
    const timer = window.setInterval(() => {
      setInternalIndex((prev) => (prev + 1) % CAMPUS_PHOTO_SCENES.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [controlledIndex, intervalMs]);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!window.innerWidth || !window.innerHeight) return;
      const nx = (e.clientX / window.innerWidth - 0.5) * 14;
      const ny = (e.clientY / window.innerHeight - 0.5) * 10;
      setParallax({ x: -nx, y: -ny });
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', handlePointerMove);
  }, []);

  const scrimClass =
    variant === 'dark'
      ? 'bg-gradient-to-br from-slate-950/78 via-slate-900/62 to-blue-950/78'
      : variant === 'hero'
      ? 'bg-gradient-to-r from-slate-950/92 via-slate-950/80 to-slate-900/58'
      : 'bg-gradient-to-br from-slate-950/48 via-slate-900/35 to-blue-950/52';

  const handleStepScene = (idx: number) => {
    if (onSelectScene) {
      onSelectScene(idx);
    } else {
      setInternalIndex(idx);
    }
  };

  return (
    <>
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden bg-slate-950 select-none"
        aria-hidden="true"
      >
        <div
          className="absolute inset-0 transition-transform duration-300 ease-out will-change-transform"
          style={{
            transform: `translate3d(${parallax.x}px, ${parallax.y}px, 0) scale(1.03)`
          }}
        >
          <CampusMotionVideo activeIndex={currentIndex} chapterDurationMs={intervalMs} />
        </div>

        {/* Contrast-preserving scrim overlay */}
        <div className={`absolute inset-0 ${scrimClass}`} />
      </div>

      {showSceneSwitcher && (
        <div className="relative z-20 mt-4 flex flex-wrap items-center justify-center gap-2">
          {CAMPUS_PHOTO_SCENES.map((scene, idx) => (
            <button
              key={scene.id}
              type="button"
              onClick={() => handleStepScene(idx)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer border backdrop-blur-md whitespace-nowrap ${
                idx === currentIndex
                  ? 'bg-amber-400 text-slate-950 border-amber-300 shadow-md font-bold'
                  : 'bg-slate-950/65 text-slate-200 border-white/20 hover:bg-slate-900/85'
              }`}
            >
              {scene.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
};
