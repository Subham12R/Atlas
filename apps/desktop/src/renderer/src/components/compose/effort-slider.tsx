/* eslint-disable @typescript-eslint/explicit-function-return-type -- ported from ComposeUI as-is */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Cpu, Flame, Gauge, Layers, Zap, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import type { ReasoningLevel } from "@/lib/api";

/* -------------------------------------------------------------------------- */
/*  AI Effort Slider: concentric-bevel reasoning effort selector with a       */
/*  squarish machined thumb locked 1:1 to a spring-driven Bayer-dither pixel  */
/*  track, animated noisy effort glow, and real ComposeUI motion icons.       */
/* -------------------------------------------------------------------------- */

const CSS = `
@keyframes aes-icon-pop {
  0% { transform: scale(0.76); opacity: 0.4; }
  65% { transform: scale(1.1); opacity: 1; }
  100% { transform: scale(1); opacity: 1; }
}
@keyframes aes-glow-noise {
  0%   { opacity: var(--g-lo); transform: translate3d(0px, 0px, 0) scale(1); }
  23%  { opacity: var(--g-hi); transform: translate3d(2px, -1px, 0) scale(1.03); }
  47%  { opacity: var(--g-mid); transform: translate3d(-2px, 1px, 0) scale(0.99); }
  71%  { opacity: var(--g-hi); transform: translate3d(1px, 1px, 0) scale(1.04); }
  100% { opacity: var(--g-lo); transform: translate3d(0px, 0px, 0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .aes-root, .aes-root * { animation: none !important; transition-duration: 1ms !important; }
}
`;

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

export interface EffortLevel {
  id: ReasoningLevel;
  label: string;
  short: string;
  icon: LucideIcon;
  tokens: string;
  latency: string;
  summary: string;
  color: string;
  rgb: readonly [number, number, number];
  /** Dither stream & noisy glow speed multiplier (slow -> fast). */
  speed: number;
}

const DEFAULT_EFFORT_LEVELS: readonly EffortLevel[] = [
  {
    id: "off",
    label: "Off",
    short: "Off",
    icon: Zap,
    tokens: "no thinking",
    latency: "fastest",
    summary: "Direct reply with no hidden reasoning.",
    color: "#10b981",
    rgb: [16, 185, 129],
    speed: 0.45,
  },
  {
    id: "low",
    label: "Low",
    short: "Low",
    icon: Gauge,
    tokens: "light",
    latency: "fast",
    summary: "A quick check before answering.",
    color: "#0ea5e9",
    rgb: [14, 165, 233],
    speed: 1.25,
  },
  {
    id: "medium",
    label: "Medium",
    short: "Medium",
    icon: Layers,
    tokens: "balanced",
    latency: "moderate",
    summary: "Balanced multi-step reasoning pass.",
    color: "#3b82f6",
    rgb: [59, 130, 246],
    speed: 2.6,
  },
  {
    id: "high",
    label: "High",
    short: "High",
    icon: Cpu,
    tokens: "deep",
    latency: "slower",
    summary: "Deep planning and edge-case checks.",
    color: "#f59e0b",
    rgb: [245, 158, 11],
    speed: 4.8,
  },
  {
    id: "max",
    label: "Maximum",
    short: "Max",
    icon: Flame,
    tokens: "maximum",
    latency: "slowest",
    summary: "Exhaustive thinking for the hardest problems.",
    color: "#8b5cf6",
    rgb: [139, 92, 246],
    speed: 8.4,
  },
];

export interface AiEffortSliderProps {
  levels?: readonly EffortLevel[];
  value?: ReasoningLevel;
  defaultValue?: ReasoningLevel;
  onChange?: (levelId: ReasoningLevel) => void;
  className?: string;
  title?: string;
  note?: string;
}

export function AiEffortSlider({
  levels = DEFAULT_EFFORT_LEVELS,
  value,
  defaultValue = "medium",
  onChange,
  className = "",
  title = "Reasoning effort",
  note,
}: AiEffortSliderProps) {
  const rootRef = useRef<HTMLElement>(null);
  const inView = true;

  const [internal, setInternal] = useState<ReasoningLevel>(defaultValue);
  const activeId = value ?? internal;
  const maxIndex = Math.max(1, levels.length - 1);
  const activeIndex = Math.max(0, levels.findIndex((l) => l.id === activeId));
  const current = levels[activeIndex] ?? levels[0];
  const intensity = (activeIndex + 1) / levels.length;

  const [isDragging, setIsDragging] = useState(false);

  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  // Single unified spring drives BOTH the pixel track and the squarish thumb 1:1.
  const simRef = useRef({
    pos: activeIndex / maxIndex,
    vel: 0,
    target: activeIndex / maxIndex,
    dragging: false,
    speed: current.speed,
    intensity,
    rgb: [...current.rgb] as [number, number, number],
    targetRgb: [...current.rgb] as [number, number, number],
    phase: 0,
  });

  useEffect(() => {
    simRef.current.speed = current.speed;
    simRef.current.intensity = intensity;
    simRef.current.targetRgb = [...current.rgb];
    if (!simRef.current.dragging) {
      simRef.current.target = activeIndex / maxIndex;
    }
  }, [activeIndex, maxIndex, current.speed, current.rgb, intensity]);

  // Unified rAF loop: physics spring + Bayer dither pixel trail + noisy effort glow.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let raf = 0;
    let last = 0;

    const draw = (now: number) => {
      const dt = Math.min(0.032, (now - (last || now)) / 1000) || 1 / 60;
      last = now;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      // Use clientWidth/clientHeight (unscaled local CSS px) so scaled preview cards stay 1:1 aligned.
      const w = Math.max(1, Math.round(canvas.clientWidth));
      const h = Math.max(1, Math.round(canvas.clientHeight));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const st = simRef.current;

      // Color interpolation
      const colorLerp = reduce ? 1 : 1 - Math.exp(-dt * 10);
      for (let c = 0; c < 3; c++) {
        st.rgb[c] += (st.targetRgb[c] - st.rgb[c]) * colorLerp;
      }

      // Unified spring for thumb + progress track (instant lock while dragging, spring snap-back on release/click)
      if (reduce || st.dragging) {
        st.pos = st.target;
        st.vel = 0;
      } else {
        const k = 320;
        const c = 21; // damping ~0.59 for a crisp, tactile snap-back spring
        const force = k * (st.target - st.pos) - c * st.vel;
        st.vel += force * dt;
        st.pos += st.vel * dt;
        // Clamp softly inside the channel edges
        if (st.pos < 0) {
          st.pos = 0;
          st.vel *= -0.25;
        } else if (st.pos > 1) {
          st.pos = 1;
          st.vel *= -0.25;
        }
        if (Math.abs(st.target - st.pos) < 0.0005 && Math.abs(st.vel) < 0.005) {
          st.pos = st.target;
          st.vel = 0;
        }
      }

      if (!reduce) {
        st.phase += dt * st.speed * 2.4;
      }

      const thumbPad = 16;
      const usableW = Math.max(1, w - thumbPad * 2);
      const thumbX = thumbPad + st.pos * usableW;

      // Sync DOM thumb 1:1 with the exact same pixel coordinate
      if (thumbRef.current) {
        thumbRef.current.style.transform = `translate3d(${thumbX.toFixed(2)}px, -50%, 0) translateX(-50%)`;
      }

      const r = Math.round(st.rgb[0]);
      const g = Math.round(st.rgb[1]);
      const b = Math.round(st.rgb[2]);

      // Ordered Bayer-dither pixel matrix locked to thumbX
      const cell = 3;
      const gap = 1.5;
      const step = cell + gap;
      const cols = Math.floor((w - 8) / step);
      const rows = Math.floor((h - 6) / step);
      const offX = (w - (cols * step - gap)) / 2;
      const offY = (h - (rows * step - gap)) / 2;
      const driftCols = Math.floor(st.phase * 2.8);

      for (let row = 0; row < rows; row++) {
        const py = offY + row * step;
        for (let col = 0; col < cols; col++) {
          const px = offX + col * step;
          const cx = px + cell * 0.5;

          if (cx > thumbX) {
            ctx.fillStyle = "rgba(148, 148, 160, 0.11)";
            ctx.fillRect(px, py, cell, cell);
            continue;
          }

          const span = Math.max(24, thumbX);
          const dist = Math.max(0, (thumbX - cx) / span);
          const baseDensity = Math.max(0.08, 1 - Math.pow(dist, 0.78) * 0.9);
          // Effort-scaled noisy dither shimmer
          const hash = Math.sin(col * 12.9898 + row * 78.233 + Math.floor(st.phase * 5) * 0.37) * 43758.5453;
          const jitter = ((hash - Math.floor(hash)) - 0.5) * 0.22 * st.intensity;
          const wave = 0.14 * Math.sin((col - st.phase * 3.2) * 0.35 + row * 0.6);
          const density = Math.max(0, Math.min(1, baseDensity + wave + jitter));

          const bayerCol = (((col - driftCols) % 4) + 4) % 4;
          const threshold = (BAYER4[row % 4][bayerCol] + 0.5) / 16;

          if (density > threshold) {
            const alpha = Math.max(0.24, Math.min(0.98, 0.98 - dist * 0.58));
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
            ctx.fillRect(px, py, cell, cell);
          } else {
            ctx.fillStyle = "rgba(148, 148, 160, 0.08)";
            ctx.fillRect(px, py, cell, cell);
          }
        }
      }

      if (inView && !reduce && !document.hidden) {
        raf = requestAnimationFrame(draw);
      }
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [inView]);

  const commitIndex = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(maxIndex, idx));
      const next = levels[clamped];
      if (!next) return;
      if (value === undefined) setInternal(next.id);
      onChange?.(next.id);
    },
    [levels, maxIndex, onChange, value],
  );

  const ratioFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const pad = 16;
    return Math.max(0, Math.min(1, (clientX - (rect.left + pad)) / Math.max(1, rect.width - pad * 2)));
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    simRef.current.dragging = true;
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = ratioFromClientX(e.clientX);
    simRef.current.target = r;
    commitIndex(Math.round(r * maxIndex));
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const r = ratioFromClientX(e.clientX);
    simRef.current.target = r;
    commitIndex(Math.round(r * maxIndex));
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    simRef.current.dragging = false;
    setIsDragging(false);
    const r = ratioFromClientX(e.clientX);
    const snapped = Math.round(r * maxIndex);
    simRef.current.target = snapped / maxIndex;
    commitIndex(snapped);
  };

  const glowDuration = `${Math.max(0.55, 2.8 - activeIndex * 0.52).toFixed(2)}s`;

  return (
    <section
      ref={rootRef}
      aria-label="AI reasoning effort"
      className={`aes-root relative w-full rounded-[18px] border border-black/[0.06] bg-zinc-100/70 p-1 dark:border-white/[0.06] dark:bg-white/[0.03] ${className}`}
    >
      <style href="compose-ai-effort-slider" precedence="default">
        {CSS}
      </style>

      <div className="relative overflow-hidden rounded-[14px] bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-card">
        {/* Bottom-anchored animated noisy gradient effort glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-32 transition-all duration-500"
          style={
            {
              background: `radial-gradient(ellipse 88% 85% at 50% 112%, ${current.color}, transparent 72%)`,
              "--g-lo": String(0.12 + intensity * 0.14),
              "--g-mid": String(0.18 + intensity * 0.2),
              "--g-hi": String(0.24 + intensity * 0.28),
              animation: `aes-glow-noise ${glowDuration} ease-in-out infinite`,
            } as React.CSSProperties
          }
        />
        {/* Clean minimal editorial header */}
        <div className="relative">
          <h3 className="truncate text-[14.5px] font-medium tracking-[-0.02em] text-zinc-950 dark:text-zinc-50">
            {title}
          </h3>
          <p className="mt-0.5 truncate text-[12px] leading-snug text-zinc-500 dark:text-zinc-400">
            {current.summary}
          </p>
          <span className="absolute right-0 top-0 font-mono text-[10.5px] text-zinc-400" aria-hidden="true">
            {current.tokens} · {current.latency}
          </span>
        </div>

        {/* Recessed dither-pixel slider well + squarish thumb locked 1:1 */}
        <div className="relative mt-4">
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Reasoning effort level"
            aria-valuemin={0}
            aria-valuemax={maxIndex}
            aria-valuenow={activeIndex}
            aria-valuetext={`${current.label} (${current.tokens})`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                e.preventDefault();
                commitIndex(activeIndex + 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                e.preventDefault();
                commitIndex(activeIndex - 1);
              } else if (e.key === "Home") {
                e.preventDefault();
                commitIndex(0);
              } else if (e.key === "End") {
                e.preventDefault();
                commitIndex(maxIndex);
              }
            }}
            className="relative h-9 w-full bg-zinc-100 shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] dark:bg-black/30 cursor-pointer touch-none rounded-[11px] outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20 dark:focus-visible:ring-white/25"
          >
            {/* Ordered Bayer-dither pixel trail canvas */}
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full rounded-[11px]"
            />

            {/* Squarish machined thumb — grows when dragged, springs back on release */}
            <div
              ref={thumbRef}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-0 will-change-transform"
              style={{
                transform: `translate3d(calc(16px + ${activeIndex / maxIndex} * (100% - 32px)), -50%, 0) translateX(-50%)`,
              }}
            >
              <span
                className="flex h-7 w-6 items-center justify-center rounded-[7px] border border-black/15 bg-white dark:border-white/25 dark:bg-zinc-100"
                style={{
                  transform: isDragging ? "scale(1.18)" : "scale(1)",
                  boxShadow: isDragging
                    ? "0 6px 16px -2px rgba(0,0,0,0.42), inset 0 1px 0 white"
                    : "0 2px 6px rgba(0,0,0,0.28), inset 0 1px 0 white",
                  transition: "transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 240ms ease",
                }}
              >
                <span
                  className="h-3.5 w-[2.5px] rounded-full transition-colors duration-300"
                  style={{ backgroundColor: current.color }}
                />
              </span>
            </div>
          </div>

          {/* Effort stops with larger, crisp ComposeUI motion icons */}
          <div className="mt-2.5 grid grid-cols-5 gap-1">
            {levels.map((lvl, idx) => {
              const isCurrent = idx === activeIndex;
              return (
                <button
                  key={lvl.id}
                  type="button"
                  aria-pressed={isCurrent}
                  aria-label={`Reasoning: ${lvl.label}`}
                  onClick={() => commitIndex(idx)}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-[9px] py-1.5 text-[11px] tracking-[-0.01em] transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/20 dark:focus-visible:ring-white/25 ${
                    isCurrent
                      ? "bg-black/[0.05] font-medium text-zinc-950 dark:bg-white/[0.08] dark:text-zinc-50"
                      : "font-normal text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300"
                  }`}
                >
                  <motion.span
                    animate={isCurrent ? { scale: [0.76, 1.12, 1], opacity: 1 } : { scale: 1, opacity: 0.85 }}
                    transition={{ duration: 0.36, ease: [0.34, 1.56, 0.64, 1] }}
                    className="inline-flex"
                  >
                    <lvl.icon size={16} strokeWidth={1.8} color={isCurrent ? lvl.color : "currentColor"} />
                  </motion.span>
                  <span>{lvl.short}</span>
                </button>
              );
            })}
          </div>
        </div>
        {note && <p className="relative mt-2 text-[10.5px] text-zinc-500 dark:text-zinc-400">{note}</p>}
      </div>
    </section>
  );
}

