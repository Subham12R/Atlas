/* eslint-disable @typescript-eslint/explicit-function-return-type -- ported from ComposeUI as-is */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

/* -------------------------------------------------------------------------- */
/*  Activity toasts: a Sonner-style stack whose toasts carry a tiny animated  */
/*  status glyph (test grid, merge graph, deploy pipeline, build bars, usage  */
/*  meter). Collapsed, the newest toast sits in front with the rest peeking   */
/*  above it; hovering or focusing fans the stack out into a list. Toasts can */
/*  be swiped right or closed, and actions update a toast in place: the text  */
/*  blur-swaps and the glyph animates to its new state.                       */
/* -------------------------------------------------------------------------- */

const CSS = `
@keyframes at-enter { from { opacity: 0; transform: scale(1.045); filter: blur(6px); } }
@keyframes at-swap { from { opacity: 0; filter: blur(4px); } }
@keyframes at-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
@keyframes at-pop { 0% { transform: scale(0.3); opacity: 0; } 60% { transform: scale(1.18); opacity: 1; } 100% { transform: scale(1); } }
@keyframes at-tint { from { fill: #5b8def; } }
@keyframes at-grow { from { transform: scaleY(0); } }
@keyframes at-busy { 0%, 100% { opacity: 0.25; transform: scale(0.75); } 50% { opacity: 1; transform: scale(1); } }
@keyframes at-pulse { 0% { transform: scale(1); opacity: 0.55; } 100% { transform: scale(2.3); opacity: 0; } }
@keyframes at-sweep { 0% { background-color: var(--at-empty); } 45% { background-color: #8ab8f2; } 100% { background-color: var(--c); } }
@media (prefers-reduced-motion: reduce) {
  .at-root, .at-root * { animation-duration: 1ms !important; animation-delay: 0ms !important; transition-duration: 1ms !important; transition-delay: 0ms !important; }
}
`;

const COLORS = {
  green: "#3ddc68",
  red: "#d6294a",
  amber: "#e3a512",
  blue: "#3f7be8",
  purple: "#7c3aed",
} as const;

export type CellTone = "empty" | "green" | "red" | "amber" | "blue";
export type PipelineStep = "pending" | "active" | "done" | "failed" | "success";

export type ActivityGlyph =
  /** Grid of squares, given row by row. `sweep` runs a blue wave before settling. */
  | { type: "cells"; cols: number; cells: readonly CellTone[]; sweep?: boolean; reverse?: boolean }
  /** A branch that leaves main and merges back. */
  | { type: "merge" }
  /** A determinate progress strip (0-1), for downloads. */
  | { type: "progress"; value: number; tone?: CellTone }
  /** An indeterminate working shimmer. */
  | { type: "busy" }
  /** Steps of a pipeline joined by a line. */
  | { type: "pipeline"; steps: readonly PipelineStep[] }
  /** Bars from 0 to 1; the last one is highlighted. */
  | { type: "bars"; values: readonly number[]; highlight: number };

export interface ActivityToastData {
  id: string;
  title: string;
  description?: ReactNode;
  /** Set the description in a monospace face (branch names, hashes). */
  mono?: boolean;
  glyph: ActivityGlyph;
  action?: { label: string; onClick: () => void };
}

export interface ActivityToasterProps {
  /** Oldest first; the last toast is the front one. */
  toasts: readonly ActivityToastData[];
  onDismiss?: (id: string) => void;
  /** How many toasts show in the collapsed stack. */
  visible?: number;
  /** Keep the stack fanned out. */
  expanded?: boolean;
  width?: number;
  className?: string;
  /** "top" anchors the front toast at the top and stacks older ones below it. */
  placement?: "top" | "bottom";
}

const H = 64;
const GAP = 10;
const PEEK = 8;
const GLYPH_W = 80;

/* --------------------------------- glyphs -------------------------------- */

function useArmed(delay = 140) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setArmed(true), delay);
    return () => window.clearTimeout(id);
  }, [delay]);
  return armed;
}

function CellsGlyph({ cols, cells, sweep, reverse }: Extract<ActivityGlyph, { type: "cells" }>) {
  const armed = useArmed();
  const cell = cols > 10 ? 5 : 7;
  const gap = cols > 10 ? 1 : 2;
  const radius = cols > 10 ? 1.25 : 1.75;
  return (
    <div
      className="grid"
      style={{
        gridTemplateColumns: `repeat(${cols}, ${cell}px)`,
        gap,
        width: cols * cell + (cols - 1) * gap,
      }}
    >
      {cells.map((tone, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const order = reverse ? cols - 1 - col : col;
        const delay = order * (sweep ? 45 : 38) + row * 12;
        const color = tone === "empty" ? "var(--at-empty)" : COLORS[tone];
        const style: CSSProperties =
          sweep && armed
            ? ({
                width: cell,
                height: cell,
                borderRadius: radius,
                "--c": color,
                animation: `at-sweep 560ms ${delay}ms cubic-bezier(.3,.7,.4,1) both`,
              } as CSSProperties)
            : {
                width: cell,
                height: cell,
                borderRadius: radius,
                backgroundColor: armed ? color : "var(--at-empty)",
                transition: `background-color 260ms ${delay}ms ease`,
              };
        return <span key={i} className="block shrink-0" style={style} />;
      })}
    </div>
  );
}

function MergeGlyph() {
  const draw = (dur: number, delay: number): CSSProperties => ({
    strokeDasharray: 1,
    animation: `at-draw ${dur}ms ${delay}ms cubic-bezier(.4,0,.2,1) both`,
  });
  const pop = (delay: number, tint = true): CSSProperties => ({
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: `at-pop 420ms ${delay}ms cubic-bezier(.3,1.4,.5,1) both${tint ? `, at-tint 500ms ${delay + 260}ms ease both` : ""}`,
  });
  return (
    <svg viewBox="0 0 80 24" width={GLYPH_W} height={24} fill="none" aria-hidden="true">
      <path d="M4 17H60" pathLength={1} className="stroke-zinc-300 dark:stroke-zinc-600" strokeWidth={1.3} style={draw(380, 120)} />
      <path d="M66 17H78" pathLength={1} className="stroke-zinc-300 dark:stroke-zinc-600" strokeWidth={1.3} style={draw(200, 900)} />
      <path
        d="M14 17C20 17 19 5 25 5H45C51 5 50 17 58 17"
        pathLength={1}
        stroke="#a7a3d9"
        strokeWidth={1.5}
        strokeLinecap="round"
        style={draw(560, 260)}
      />
      <circle cx={4} cy={17} r={2.6} className="fill-zinc-400" style={pop(60, false)} />
      <circle cx={31} cy={5} r={2.7} fill={COLORS.purple} style={pop(480)} />
      <circle cx={39} cy={5} r={2.7} fill={COLORS.purple} style={pop(580)} />
      <circle cx={62} cy={17} r={4.4} fill={COLORS.purple} style={pop(800)} />
    </svg>
  );
}

function PipelineNode({ x, step }: { x: number; step: PipelineStep }) {
  const pop: CSSProperties = { transformBox: "fill-box", transformOrigin: "center", animation: "at-pop 380ms cubic-bezier(.3,1.4,.5,1) both" };
  switch (step) {
    case "pending":
      return <circle cx={x} cy={12} r={3.2} strokeWidth={1.2} className="fill-[var(--at-card)] stroke-zinc-400 dark:stroke-zinc-500" />;
    case "active":
      return (
        <g>
          <circle cx={x} cy={12} r={3.4} stroke={COLORS.blue} strokeWidth={1} style={{ transformBox: "fill-box", transformOrigin: "center", animation: "at-pulse 1100ms ease-out infinite" }} />
          <circle cx={x} cy={12} r={3.4} stroke={COLORS.blue} strokeWidth={1.7} className="fill-[var(--at-card)]" style={pop} />
        </g>
      );
    case "done":
      return <circle cx={x} cy={12} r={3.4} fill={COLORS.green} style={pop} />;
    case "failed":
      return (
        <g style={pop}>
          <circle cx={x} cy={12} r={6.6} fill={COLORS.red} />
          <path d={`M${x - 2.2} 9.8l4.4 4.4M${x + 2.2} 9.8l-4.4 4.4`} stroke="white" strokeWidth={1.7} strokeLinecap="round" />
        </g>
      );
    case "success":
      return (
        <g style={pop}>
          <circle cx={x} cy={12} r={6.6} fill={COLORS.green} />
          <path d={`M${x - 2.6} 12.2l1.8 1.8 3.4-3.6`} stroke="white" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
  }
}

function PipelineGlyph({ steps }: { steps: readonly PipelineStep[] }) {
  const xs = steps.map((_, i) => 6 + (i * 68) / Math.max(1, steps.length - 1));
  const lit = (s: PipelineStep) => s !== "pending";
  return (
    <svg viewBox="0 0 80 24" width={GLYPH_W} height={24} fill="none" aria-hidden="true">
      {xs.slice(1).map((x, i) => (
        <path
          key={`l${i}`}
          d={`M${xs[i]} 12H${x}`}
          strokeWidth={1.4}
          stroke={steps[i] === "done" && lit(steps[i + 1]) ? COLORS.green : undefined}
          className="stroke-zinc-300 transition-[stroke] duration-300 dark:stroke-zinc-600"
        />
      ))}
      {steps.map((s, i) => (
        <PipelineNode key={`${i}-${s}`} x={xs[i]} step={s} />
      ))}
    </svg>
  );
}

function BarsGlyph({ values, highlight }: { values: readonly number[]; highlight: number }) {
  const all = [...values, highlight];
  const w = 6.2;
  const step = (GLYPH_W - w) / (all.length - 1);
  return (
    <svg viewBox="0 0 80 24" width={GLYPH_W} height={24} aria-hidden="true">
      {all.map((v, i) => {
        const last = i === all.length - 1;
        const h = Math.max(2, v * 22);
        return (
          <rect
            key={i}
            x={i * step}
            y={23 - h}
            width={w}
            height={h}
            rx={1.2}
            fill={last ? COLORS.green : undefined}
            className={last ? undefined : "fill-zinc-300 dark:fill-zinc-600"}
            style={{
              transformBox: "fill-box",
              transformOrigin: "50% 100%",
              animation: last
                ? `at-grow 420ms ${180 + i * 55}ms cubic-bezier(.3,1.3,.5,1) both, at-tint 380ms ${420 + i * 55}ms ease both`
                : `at-grow 420ms ${120 + i * 55}ms cubic-bezier(.3,1.3,.5,1) both`,
            }}
          />
        );
      })}
    </svg>
  );
}

function ProgressGlyph({ value, tone = "blue" }: { value: number; tone?: CellTone }) {
  const cols = 13;
  const lit = Math.round(Math.max(0, Math.min(1, value)) * cols * 2);
  const cells: CellTone[] = Array.from({ length: cols * 2 }, (_, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    return col * 2 + row < lit ? tone : "empty";
  });
  return <CellsGlyph type="cells" cols={cols} cells={cells} />;
}

function BusyGlyph() {
  return (
    <svg viewBox="0 0 80 24" width={GLYPH_W} height={24} fill="none" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <circle key={i} cx={8 + i * 16} cy={12} r={3.2} fill={COLORS.blue}
          style={{ transformBox: "fill-box", transformOrigin: "center", animation: `at-busy 1100ms ${i * 130}ms ease-in-out infinite` }} />
      ))}
    </svg>
  );
}

function Glyph({ glyph }: { glyph: ActivityGlyph }) {
  switch (glyph.type) {
    case "progress":
      return <ProgressGlyph value={glyph.value} tone={glyph.tone} />;
    case "busy":
      return <BusyGlyph />;
    case "cells":
      return <CellsGlyph {...glyph} />;
    case "merge":
      return <MergeGlyph />;
    case "pipeline":
      return <PipelineGlyph steps={glyph.steps} />;
    case "bars":
      return <BarsGlyph values={glyph.values} highlight={glyph.highlight} />;
  }
}

/* --------------------------------- toast --------------------------------- */

interface ToastCardProps {
  toast: ActivityToastData;
  front: boolean;
  expanded: boolean;
  canSwipe: boolean;
  onDismiss: (id: string) => void;
}

function ToastCard({ toast, front, expanded, canSwipe, onDismiss }: ToastCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; dx: number; id: number } | null>(null);
  const leaving = useRef(false);

  const leave = useCallback(
    (fromDx = 0) => {
      const el = cardRef.current;
      if (!el || leaving.current) return;
      leaving.current = true;
      el.style.transition = "transform 260ms cubic-bezier(.5,0,.75,0), opacity 220ms ease, filter 220ms ease";
      el.style.transform = `translateX(${Math.max(fromDx, 0) + 220}px)`;
      el.style.opacity = "0";
      el.style.filter = "blur(4px)";
      window.setTimeout(() => onDismiss(toast.id), 230);
    },
    [onDismiss, toast.id],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!canSwipe || leaving.current || (e.target as HTMLElement).closest("button")) return;
    drag.current = { x: e.clientX, dx: 0, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.style.transition = "none";
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const raw = e.clientX - d.x;
    d.dx = raw < 0 ? raw * 0.2 : raw;
    e.currentTarget.style.transform = `translateX(${d.dx}px)`;
    e.currentTarget.style.opacity = String(1 - Math.min(0.6, Math.max(0, d.dx) / 260));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.dx > 90) return leave(d.dx);
    const el = e.currentTarget;
    el.style.transition = "transform 420ms cubic-bezier(.3,1.3,.5,1), opacity 200ms ease";
    el.style.transform = "";
    el.style.opacity = "";
  };

  return (
    <div
      ref={cardRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={(e) => {
        if (e.key === "Delete" || e.key === "Backspace") leave();
      }}
      className={`relative h-full w-full touch-pan-y select-none ${canSwipe ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <div
        className="flex h-full w-full items-center gap-3.5 rounded-[18px] bg-[var(--at-card)] pl-4 pr-3 shadow-[0_0_0_1px_rgba(0,0,0,0.035),0_2px_6px_-2px_rgba(0,0,0,0.06),0_10px_24px_-10px_rgba(0,0,0,0.12)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.07),0_10px_24px_-10px_rgba(0,0,0,0.6)]"
        style={{ animation: "at-enter 420ms cubic-bezier(.22,1,.36,1) both" }}
      >
        <div
          className="flex shrink-0 items-center transition-opacity duration-300"
          style={{ width: GLYPH_W, opacity: front || expanded ? 1 : 0 }}
        >
          <Glyph glyph={toast.glyph} />
        </div>
        <div className="min-w-0 flex-1 leading-tight transition-opacity duration-300" style={{ opacity: front || expanded ? 1 : 0 }}>
          <p key={toast.title} className="truncate text-[14px] font-medium text-zinc-900 dark:text-zinc-50" style={{ animation: "at-swap 260ms ease both" }}>
            {toast.title}
          </p>
          {toast.description != null && (
            <p
              key={typeof toast.description === "string" ? toast.description : undefined}
              className={`mt-0.5 truncate text-zinc-500 dark:text-zinc-400 ${toast.mono ? "font-mono text-[11.5px]" : "text-[12.5px]"}`}
              style={{ animation: "at-swap 300ms 40ms ease both" }}
            >
              {toast.description}
            </p>
          )}
        </div>
        {toast.action && (
          <button
            key={toast.action.label}
            type="button"
            tabIndex={front || expanded ? 0 : -1}
            onClick={toast.action.onClick}
            className="shrink-0 cursor-pointer rounded-full bg-[#e8eefc] px-3 py-1 text-[12.5px] font-medium text-[#2d4fc4] outline-none transition-[transform,background-color] duration-200 hover:bg-[#dce6fb] focus-visible:ring-2 focus-visible:ring-blue-400/60 active:scale-95 dark:bg-blue-400/15 dark:text-blue-300 dark:hover:bg-blue-400/25"
            style={{ animation: "at-swap 260ms ease both", opacity: front || expanded ? undefined : 0 }}
          >
            {toast.action.label}
          </button>
        )}
        <button
          type="button"
          aria-label={`Dismiss ${toast.title}`}
          tabIndex={expanded ? 0 : -1}
          onClick={() => leave()}
          className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-zinc-400 outline-none transition-[opacity,transform,color] duration-300 hover:text-zinc-700 focus-visible:ring-2 focus-visible:ring-zinc-400/60 dark:hover:text-zinc-200"
          style={{ opacity: expanded ? 1 : 0, transform: expanded ? "none" : "rotate(-90deg) scale(0.6)", pointerEvents: expanded ? "auto" : "none" }}
        >
          <svg viewBox="0 0 12 12" width={10} height={10} aria-hidden="true">
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/* -------------------------------- toaster -------------------------------- */

export function ActivityToaster({
  toasts,
  onDismiss,
  visible = 3,
  expanded: forceExpanded = false,
  width = 380,
  className = "",
  placement = "bottom",
}: ActivityToasterProps) {
  const dir = placement === "top" ? 1 : -1;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const leaveTimer = useRef<number | undefined>(undefined);

  const list = toasts.filter((t) => !gone.has(t.id));
  const n = list.length;
  const expanded = (forceExpanded || hovered || focused) && n > 0;

  const dismiss = useCallback(
    (id: string) => {
      if (onDismiss) onDismiss(id);
      else setGone((g) => new Set(g).add(id));
    },
    [onDismiss],
  );

  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  const height = n === 0 ? H : expanded ? n * H + (n - 1) * GAP : H + PEEK * Math.min(n - 1, visible - 1);

  return (
    <section
      aria-label={`Notifications, ${n}`}
      className={`at-root relative [--at-card:#ffffff] [--at-empty:#e4e4e7] dark:[--at-card:#1c1c1f] dark:[--at-empty:#3a3a40] ${className}`}
      style={{ width, height, pointerEvents: n ? "auto" : "none", transition: "height 460ms cubic-bezier(.3,1.15,.5,1)" }}
      onPointerEnter={() => {
        window.clearTimeout(leaveTimer.current);
        setHovered(true);
      }}
      onPointerLeave={() => {
        leaveTimer.current = window.setTimeout(() => setHovered(false), 140);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setHovered(false);
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }}
    >
      <style href="compose-activity-toasts" precedence="default">
        {CSS}
      </style>
      <ol className="absolute inset-0">
        {list.map((t, i) => {
          const f = n - 1 - i; // 0 = front
          const y = dir * (expanded ? f * (H + GAP) : f * PEEK);
          const scale = expanded ? 1 : Math.max(0.8, 1 - f * 0.045);
          const shown = expanded || f < visible;
          return (
            <li
              key={t.id}
              aria-hidden={!shown}
              className={`absolute inset-x-0 ${placement === "top" ? "top-0" : "bottom-0"}`}
              style={{
                height: H,
                zIndex: n - f,
                transformOrigin: placement === "top" ? "50% 100%" : "50% 0%",
                transform: `translateY(${y}px) scale(${scale})`,
                opacity: shown ? 1 : 0,
                transition: "transform 480ms cubic-bezier(.3,1.15,.5,1), opacity 300ms ease",
              }}
            >
              <ToastCard toast={t} front={f === 0} expanded={expanded} canSwipe={expanded || f === 0} onDismiss={dismiss} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}

