import {
useCallback,
useEffect,
useLayoutEffect,
useMemo,
useRef,
useState,
type CSSProperties,
type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "./SafeAreaTopScrim";
import { Tour, TOUR_STEPS, TOUR_STORAGE_KEY, type TourStepId } from "./Tour";
import { api, type ApiResponse } from "./api";
import { parseArchive, type ParsedDataset } from "./parseArchive";
import { MUSE_PROMPT } from "./musePrompt";
import { createAvatar } from "@dicebear/core";
import * as lorelei from "@dicebear/lorelei";
import {
DEMO_DATASET,
DEMO_CLUSTERS,
DEMO_POSTS,
DEMO_CLUSTER_LABELS,
getStressDemo,
type StressScale,
} from "./demoData";

type Dataset = ApiResponse<typeof api, "getDataset">;
type FriendMonth = Dataset["friends"][number]["months"][number];

// Absolute month index: year * 12 + (month - 1). All period selection in
// the app is a [fromIdx, toIdx] pair of these.
const monthIdxOf = (year: number, month: number) => year * 12 + (month - 1);

function fmtMonth(idx: number): string {
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

// Enter during zhuyin/pinyin confirms a candidate. Chrome reports that key as
// composing (or keyCode 229). Safari ends composition first, then sends Enter.
function enterIsImeConfirm(e: {
  keyCode: number;
  nativeEvent: { isComposing: boolean };
  currentTarget: HTMLInputElement;
}): boolean {
  if (e.nativeEvent.isComposing || e.keyCode === 229) return true;
  return e.currentTarget.dataset.imeJustEnded === "1";
}

function markImeEnded(el: HTMLInputElement) {
  el.dataset.imeJustEnded = "1";
  queueMicrotask(() => {
    delete el.dataset.imeJustEnded;
  });
}

const taipeiMonthFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "numeric",
});

// Absolute month index (Asia/Taipei) of an epoch-ms instant.
function monthIdxOfMs(ms: number): number {
  let year = NaN;
  let month = NaN;
  for (const part of taipeiMonthFmt.formatToParts(new Date(ms))) {
    if (part.type === "year") year = Number(part.value);
    if (part.type === "month") month = Number(part.value);
  }
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    const d = new Date(ms);
    return d.getFullYear() * 12 + d.getMonth();
  }
  return year * 12 + (month - 1);
}

interface Weights {
  comments: number;
  messages: number;
  likes: number;
  wall: number;
}

interface ScoredFriend {
  name: string;
  likes: number;
  comments: number;
  msgSent: number;
  msgReceived: number;
  messages: number;
  wall: number;
  score: number;
}

const DEFAULT_WEIGHTS: Weights = { comments: 3, messages: 2, likes: 1, wall: 2 };

// Weights are a UI preference: persisted in the browser for both modes.
const WEIGHTS_KEY = "fb-weights-v1";
function loadWeights(): Weights {
  try {
    const raw = localStorage.getItem(WEIGHTS_KEY);
    if (!raw) return DEFAULT_WEIGHTS;
    const p = JSON.parse(raw) as Partial<Weights>;
    const num = (v: unknown, d: number) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
    return {
      comments: num(p.comments, DEFAULT_WEIGHTS.comments),
      messages: num(p.messages, DEFAULT_WEIGHTS.messages),
      likes: num(p.likes, DEFAULT_WEIGHTS.likes),
      wall: num(p.wall, DEFAULT_WEIGHTS.wall),
    };
  } catch {
    return DEFAULT_WEIGHTS;
  }
}

// Backup of everything the user edits by hand: manual circles,
// automatic-circle names, circle memberships, and the closeness weights.
// Exported/imported as one JSON file from the 更多 panel.
interface BackupData {
  app: "fb-friend-graph-backup";
  version: 1;
  exportedAt: string;
  weights: Weights;
  manualCircles: { id: string; name: string }[];
  autoCircleNames: Record<string, string>;
  memberships: Record<string, MembershipOverride>;
}

function parseBackup(text: string): BackupData | null {
  try {
    const p = JSON.parse(text) as Partial<BackupData>;
    if (p.app !== "fb-friend-graph-backup" || p.version !== 1) return null;
    if (!Array.isArray(p.manualCircles)) return null;
    for (const c of p.manualCircles) {
      if (typeof c?.id !== "string" || typeof c?.name !== "string") return null;
    }
    const w = p.weights as Partial<Weights> | undefined;
    const num = (v: unknown, d: number) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
    const weights: Weights = {
      comments: num(w?.comments, DEFAULT_WEIGHTS.comments),
      messages: num(w?.messages, DEFAULT_WEIGHTS.messages),
      likes: num(w?.likes, DEFAULT_WEIGHTS.likes),
      wall: num(w?.wall, DEFAULT_WEIGHTS.wall),
    };
    const autoCircleNames: Record<string, string> = {};
    if (p.autoCircleNames && typeof p.autoCircleNames === "object") {
      for (const [k, v] of Object.entries(p.autoCircleNames)) {
        if (typeof v === "string" && v.trim()) autoCircleNames[k] = v;
      }
    }
    const memberships: Record<string, MembershipOverride> = {};
    if (p.memberships && typeof p.memberships === "object") {
      for (const [friend, o] of Object.entries(p.memberships)) {
        const oo = o as Partial<MembershipOverride> | null;
        if (!oo || typeof oo !== "object") continue;
        memberships[friend] = {
          primary: typeof oo.primary === "string" ? oo.primary : null,
          secondary: Array.isArray(oo.secondary)
            ? oo.secondary.filter((k): k is string => typeof k === "string")
            : [],
        };
      }
    }
    return {
      app: "fb-friend-graph-backup",
      version: 1,
      exportedAt: typeof p.exportedAt === "string" ? p.exportedAt : "",
      weights,
      manualCircles: p.manualCircles.map((c) => ({ id: c.id, name: c.name })),
      autoCircleNames,
      memberships,
    };
  } catch {
    return null;
  }
}

/* Manual circles （小圈圈）: community indices at or above MANUAL_BASE are
   user-defined circles (index − MANUAL_BASE = position in the list). */
const MANUAL_BASE = 1000;
const DEMO_CIRCLES_KEY = "fb-circles-demo-v1";

/* Circle keys address any circle uniformly: "auto:<communityIndex>" for
   an automatic community, "manual:<circleId>" for a user-made circle.
   A friend's membership = one primary key （主圈子， decides graph
   territory/color and post-analysis bucket) plus any number of
   secondary keys （附加圈子）. No stored override → the primary is the
   computed automatic community and there are no secondaries. */
type CircleKey = string;
const autoKey = (index: number): CircleKey => `auto:${index}`;
const manualKey = (id: string): CircleKey => `manual:${id}`;

interface MembershipOverride {
  primary: CircleKey | null;
  secondary: CircleKey[];
}

interface DemoCircleState {
  circles: { id: string; name: string }[];
  // Custom names for automatic communities, keyed by community index.
  autoNames: Record<string, string>;
  // Membership overrides per friend name.
  memberships: Record<string, MembershipOverride>;
}

function loadDemoCircles(): DemoCircleState {
  const empty: DemoCircleState = { circles: [], autoNames: {}, memberships: {} };
  try {
    const raw = window.localStorage.getItem(DEMO_CIRCLES_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<DemoCircleState> & {
      assignments?: Record<string, string>;
    };
    if (!Array.isArray(parsed.circles)) return empty;
    const circles = parsed.circles.filter(
      (c): c is { id: string; name: string } =>
        typeof c?.id === "string" && typeof c?.name === "string",
    );
    const autoNames: Record<string, string> = {};
    if (parsed.autoNames && typeof parsed.autoNames === "object") {
      for (const [k, v] of Object.entries(parsed.autoNames)) {
        if (typeof v === "string" && v) autoNames[k] = v;
      }
    }
    const memberships: Record<string, MembershipOverride> = {};
    if (parsed.memberships && typeof parsed.memberships === "object") {
      for (const [friend, m] of Object.entries(parsed.memberships)) {
        if (!m || typeof m !== "object") continue;
        const mm = m as Partial<MembershipOverride>;
        memberships[friend] = {
          primary: typeof mm.primary === "string" ? mm.primary : null,
          secondary: Array.isArray(mm.secondary)
            ? mm.secondary.filter((k): k is string => typeof k === "string")
            : [],
        };
      }
    }
    // v1 state stored single manual assignments — migrate them to
    // primary manual memberships so nothing the user set is lost.
    if (parsed.assignments && typeof parsed.assignments === "object") {
      for (const [friend, cid] of Object.entries(parsed.assignments)) {
        if (typeof cid === "string" && !memberships[friend]) {
          memberships[friend] = { primary: manualKey(cid), secondary: [] };
        }
      }
    }
    return { circles, autoNames, memberships };
  } catch {
    // Corrupt or unavailable storage — start empty.
    return empty;
  }
}

function scoreFriend(
  months: FriendMonth[],
  fromIdx: number,
  toIdx: number,
  w: Weights,
): ScoredFriend | null {
  let likes = 0, comments = 0, msgSent = 0, msgReceived = 0, wall = 0;
  for (const y of months) {
    const idx = monthIdxOf(y.year, y.month);
    if (idx < fromIdx || idx > toIdx) continue;
    likes += y.likes;
    comments += y.comments;
    msgSent += y.msgSent;
    msgReceived += y.msgReceived;
    wall += y.wall;
  }
  const messages = msgSent + msgReceived;
  const score =
    comments * w.comments + messages * w.messages + likes * w.likes + wall * w.wall;
  if (score <= 0) return null;
  return { name: "", likes, comments, msgSent, msgReceived, messages, wall, score };
}

function periodScore(y: FriendMonth, w: Weights): number {
  return (
    y.comments * w.comments +
    (y.msgSent + y.msgReceived) * w.messages +
    y.likes * w.likes +
    y.wall * w.wall
  );
}

/* ---------------- Post analysis data ---------------- */

interface PostView {
  id: string;
  ts: number;
  text: string;
  topics: string[];
  responders: { name: string; kind: "comment" | "like" }[];
}

// Theme extraction for real imported posts: hashtags plus a small
// keyword dictionary. Demo posts carry their authored topics instead.
const TOPIC_KEYWORDS: [string, string[]][] = [
  ["旅行", ["旅行", "旅遊", "出國", "日本", "機票", "飯店", "行程", "環島", "爬山", "露營"]],
  ["美食", ["美食", "餐廳", "好吃", "料理", "咖啡", "甜點", "拉麵", "小吃"]],
  ["工作與接案", ["接案", "客戶", "專案", "工作", "公司", "創業", "產品", "案子"]],
  ["家庭與親子", ["小孩", "孩子", "女兒", "兒子", "家人", "媽媽", "爸爸", "阿嬤", "親子"]],
  ["運動", ["跑步", "健身", "籃球", "羽球", "運動", "比賽", "球賽", "路跑"]],
  ["科技", ["AI", "人工智慧", "程式", "軟體", "科技", "自動化", "工具"]],
  ["寫作與閱讀", ["寫作", "文章", "出版", "閱讀", "這本書", "心得", "讀者"]],
  ["攝影", ["攝影", "拍照", "相機", "照片", "鏡頭"]],
  ["投資理財", ["投資", "股票", "理財", "基金", "定存"]],
];

function extractTopics(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/#([^\s#，。！？]{1,20})/g)) {
    const tag = m[1];
    if (tag && !out.includes(tag)) out.push(tag);
  }
  for (const [label, words] of TOPIC_KEYWORDS) {
    if (out.length >= 3) break;
    if (!out.includes(label) && words.some((w) => text.includes(w))) {
      out.push(label);
    }
  }
  return out.slice(0, 3);
}

/* ---------------- Avatars (initial + color, pre-rendered & cached) -------- */

// Low-saturation pastel palette: soft on the white page yet still
// distinguishable per circle. Fills are light, so avatar initials are
// drawn in a dark slate (AVATAR_TEXT) to keep readable contrast.
const CLUSTER_COLORS = [
  "#b3a6e3", "#93cfc9", "#ecc98f", "#eeb3cd", "#a3bde8", "#bcd69a", "#d3bf9f",
  "#9ec9dd", "#e3abab", "#bfb0e0", "#a5d3bd", "#ecd3a0", "#aebfe0", "#dfaece",
];
const FALLBACK_COLORS = [
  "#eec39b", "#a3bde8", "#93cfc9", "#eeb3cd", "#b3a6e3",
  "#bcd69a", "#ecc98f", "#9ec9dd", "#e3abab", "#bcd69a",
];
const AVATAR_TEXT = "#050505";

// Cluster assignment of whichever demo bundle is on screen (1000 /
// 5000 / 20000 have different name sets). The App swaps this whenever
// the bundle changes; real-data friends fall through to the hash colors.
let activeDemoClusters: Record<string, number> = DEMO_CLUSTERS;

function avatarColor(name: string): string {
  const cluster = activeDemoClusters[name];
  if (cluster !== undefined) {
    return CLUSTER_COLORS[cluster % CLUSTER_COLORS.length] ?? "#65676b";
  }
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length] ?? "#65676b";
}

function initialOf(name: string): string {
  const t = name.trim();
  return t ? t.charAt(0).toUpperCase() : "?";
}

// Community (小圈圈) colors; -1 is the misc bucket for lone friends.
function communityColor(c: number): string {
  if (c < 0) return "#9aa3b8";
  return CLUSTER_COLORS[c % CLUSTER_COLORS.length] ?? "#65676b";
}

/* Real friend photos (from the user's own avatar-pack import): name →
   loaded <img>. Canvas views and the DOM Avatar consult this registry
   before falling back to the generated initial sprite; a tiny pub/sub
   repaints the page when an image finishes loading. */
const photoImages = new Map<string, HTMLImageElement>();
const photoListeners = new Set<() => void>();
function setPhotoImage(name: string, src: string) {
  if (photoImages.get(name)?.src === src) return;
  const img = new Image();
  img.onload = () => {
    photoListeners.forEach((f) => f());
  };
  img.src = src;
  photoImages.set(name, img);
}
function dropPhotoImage(name: string) {
  photoImages.delete(name);
}
function photoImageOf(name: string): HTMLImageElement | null {
  const img = photoImages.get(name);
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}
function usePhotoTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((t) => t + 1);
    photoListeners.add(fn);
    return () => {
      photoListeners.delete(fn);
    };
  }, []);
}

function portraitUrlOf(name: string): string | null {
  const canvas = avatarCache.get(name);
  const url = canvas && (canvas as HTMLCanvasElement & { portraitUrl?: string }).portraitUrl;
  return url || null;
}
function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  usePhotoTick();
  const src = photoImageOf(name)?.src || portraitUrlOf(name) || "";
  if (!src) getAvatarImage(name);
  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-bold"
      style={{
        width: size,
        height: size,
        backgroundColor: avatarColor(name),
        color: AVATAR_TEXT,
        fontSize: Math.round(size * 0.44),
      }}
    >
      {initialOf(name)}
    </span>
  );
}

// Offscreen avatar sprites, rendered once per friend and reused every frame.
const SKIN_COLORS = ["ffdbb4", "edb98a", "d08b5b", "ae5d29", "614335"];
const HAIR_COLORS = ["0e0e0e", "3a1d0c", "6a4e35", "cb9e6e", "e8e1e1", "ab2e2e"];
function hashName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function demoPortrait(name: string): HTMLCanvasElement {
  const h = hashName(name);
  const svg = createAvatar(lorelei, {
    seed: name,
    size: 96,
    backgroundColor: ["f0f2f5"],
    skinColor: [SKIN_COLORS[h % SKIN_COLORS.length] ?? "edb98a"],
    hairColor: [HAIR_COLORS[(h >>> 8) % HAIR_COLORS.length] ?? "3a1d0c"],
  }).toString();
  const c = document.createElement("canvas");
  c.width = 96;
  c.height = 96;
  const img = new Image();
  img.onload = () => {
    const g = c.getContext("2d");
    if (!g) return;
    g.drawImage(img, 0, 0, 96, 96);
    (c as HTMLCanvasElement & { portraitUrl?: string }).portraitUrl = c.toDataURL("image/png");
    photoListeners.forEach((fn) => fn());
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return c;
}
const avatarCache = new Map<string, HTMLCanvasElement>();
function getAvatarImage(name: string, color?: string): HTMLCanvasElement {
  const key = color ? `${name}|${color}` : name;
  const cached = avatarCache.get(key);
  if (cached) return cached;
  const c = demoPortrait(name);
  avatarCache.set(key, c);
  return c;
}

/* ---------------- Canvas stage: pan / zoom / pinch / tap ------------------ */

interface Transform {
  scale: number;
  tx: number;
  ty: number;
}

interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

type DrawFn = (ctx: CanvasRenderingContext2D, t: Transform) => void;

const clampScale = (s: number) => Math.min(10, Math.max(0.15, s));

function CanvasStage({
  bounds,
  draw,
  onTap,
  onHover,
  onHoverEnd,
  onGestureStart,
  onNodeDragStart,
  onNodeDragMove,
  onNodeDragEnd,
  onNodeDragCancel,
  ariaLabel,
}: {
  bounds: WorldBounds;
  draw: DrawFn;
  // Tap: world coords plus the tap's screen coords (for anchoring a
  // tooltip to the tapped spot).
  onTap: (wx: number, wy: number, sx: number, sy: number) => void;
  // Hover tracking; returning true means a friend node/bubble is
  // under the pointer, so the stage shows the pointer cursor (arrow
  // elsewhere; the grab hand appears only while Space is held).
  onHover?: (wx: number, wy: number) => boolean | void;
  onHoverEnd?: () => void;
  // Fired when a pan / pinch / wheel-zoom gesture actually starts, so
  // views can dismiss anchored UI that would otherwise go stale.
  onGestureStart?: () => void;
  // Node dragging (graph re-circling): when the start hook claims the
  // gesture (returns true), the drag moves the node instead of panning,
  // and the tap is suppressed. Dragging empty space still pans; a tap
  // without movement still selects.
  onNodeDragStart?: (wx: number, wy: number) => boolean;
  onNodeDragMove?: (wx: number, wy: number) => void;
  onNodeDragEnd?: (wx: number, wy: number) => void;
  onNodeDragCancel?: () => void;
  ariaLabel: string;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ w: 0, h: 0 });
  const tRef = useRef<Transform>({ scale: 1, tx: 0, ty: 0 });
  const fittedRef = useRef(false);
  // Scale of the fit-to-view transform; the toolbar percentage is the
  // current scale relative to it (100% = full view).
  const fitScaleRef = useRef(1);
  const [zoomPct, setZoomPct] = useState(100);
  const zoomPctRef = useRef(100);
  const [zoomRatio, setZoomRatio] = useState(1);
  const zoomRatioRef = useRef(1);
  const rafRef = useRef(0);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const onTapRef = useRef(onTap);
  onTapRef.current = onTap;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  const onHoverEndRef = useRef(onHoverEnd);
  onHoverEndRef.current = onHoverEnd;
  const onGestureStartRef = useRef(onGestureStart);
  onGestureStartRef.current = onGestureStart;
  const dragStartRef = useRef(onNodeDragStart);
  dragStartRef.current = onNodeDragStart;
  const dragMoveRef = useRef(onNodeDragMove);
  dragMoveRef.current = onNodeDragMove;
  const dragEndRef = useRef(onNodeDragEnd);
  dragEndRef.current = onNodeDragEnd;
  const dragCancelRef = useRef(onNodeDragCancel);
  dragCancelRef.current = onNodeDragCancel;
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const boundsKey = JSON.stringify(bounds);

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || sizeRef.current.w === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawRef.current(ctx, tRef.current);
    const pct =
      fitScaleRef.current > 0
        ? Math.round((tRef.current.scale / fitScaleRef.current) * 100)
        : 100;
    if (pct !== zoomPctRef.current) {
      zoomPctRef.current = pct;
      setZoomPct(pct);
    }
    const ratio =
      fitScaleRef.current > 0 ? tRef.current.scale / fitScaleRef.current : 1;
    if (Math.abs(ratio - zoomRatioRef.current) > 0.0005) {
      zoomRatioRef.current = ratio;
      setZoomRatio(ratio);
    }
  }, []);

  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      render();
    });
  }, [render]);

  const fit = useCallback(() => {
    const { w, h } = sizeRef.current;
    if (!w || !h) return;
    const b = boundsRef.current;
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    const scale = Math.min((w - 32) / bw, (h - 32) / bh);
    fitScaleRef.current = scale;
    tRef.current = {
      scale,
      tx: w / 2 - (b.minX + bw / 2) * scale,
      ty: h / 2 - (b.minY + bh / 2) * scale,
    };
    fittedRef.current = true;
    requestDraw();
  }, [requestDraw]);

  // Smooth animated zoom (toolbar buttons): ease the transform toward
  // the target over ~240ms; any manual gesture cancels the animation.
  const animRef = useRef(0);
  const animateTo = useCallback(
    (target: Transform) => {
      cancelAnimationFrame(animRef.current);
      const from = { ...tRef.current };
      const start = performance.now();
      const step = (now: number) => {
        const k = Math.min(1, (now - start) / 240);
        const e = 1 - Math.pow(1 - k, 3);
        tRef.current = {
          scale: from.scale + (target.scale - from.scale) * e,
          tx: from.tx + (target.tx - from.tx) * e,
          ty: from.ty + (target.ty - from.ty) * e,
        };
        requestDraw();
        if (k < 1) animRef.current = requestAnimationFrame(step);
      };
      animRef.current = requestAnimationFrame(step);
    },
    [requestDraw],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      onGestureStartRef.current?.();
      const { w, h } = sizeRef.current;
      if (!w || !h) return;
      const t = tRef.current;
      const cx = w / 2;
      const cy = h / 2;
      const wx = (cx - t.tx) / t.scale;
      const wy = (cy - t.ty) / t.scale;
      const scale = clampScale(t.scale * factor);
      animateTo({ scale, tx: cx - wx * scale, ty: cy - wy * scale });
    },
    [animateTo],
  );

  const fitAnimated = useCallback(() => {
    onGestureStartRef.current?.();
    const { w, h } = sizeRef.current;
    if (!w || !h) return;
    const b = boundsRef.current;
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    const scale = Math.min((w - 32) / bw, (h - 32) / bh);
    fitScaleRef.current = scale;
    animateTo({
      scale,
      tx: w / 2 - (b.minX + bw / 2) * scale,
      ty: h / 2 - (b.minY + bh / 2) * scale,
    });
  }, [animateTo]);

  // Canvas sizing (DPR-aware) + first fit.
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      // Always render at the display's real DPR (capped at 2) — also
      // during playback. An earlier playback optimization dropped the
      // backing store to DPR 1, which upscaled every label and made
      // text blurry on retina displays; playback performance is carried
      // by batched strokes / link caps instead.
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      sizeRef.current = { w: width, h: height };
      if (!fittedRef.current) fit();
      else requestDraw();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [fit, requestDraw]);

  // New data bounds → refit to full view.
  useEffect(() => {
    fittedRef.current = false;
    fit();
  }, [boundsKey, fit]);

  // Redraw after any parent render (selection / data changed).
  useEffect(() => {
    requestDraw();
  });

  // Wheel zoom (needs a non-passive listener to prevent page scroll).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(animRef.current);
      onGestureStartRef.current?.();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const t = tRef.current;
      const wx = (mx - t.tx) / t.scale;
      const wy = (my - t.ty) / t.scale;
      t.scale = clampScale(t.scale * Math.exp(-e.deltaY * 0.0026));
      t.tx = mx - wx * t.scale;
      t.ty = my - wy * t.scale;
      requestDraw();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [requestDraw]);

  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const cursorRef = useRef("default");
  const lastHitRef = useRef(false);
  const spaceRef = useRef(false);
  const applyCursor = useCallback((c: string) => {
    if (cursorRef.current === c) return;
    cursorRef.current = c;
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = c;
  }, []);
  // Cursor model (Figma-style): plain arrow by default, pointer over a
  // friend node/bubble; holding Space switches to the grab hand —
  // grab, or grabbing while space-dragging pans the view. A normal
  // mouse drag also pans, but the cursor stays an arrow.
  const computeCursor = useCallback(() => {
    if (spaceRef.current) {
      return pointersRef.current.size > 0 ? "grabbing" : "grab";
    }
    if (pointersRef.current.size > 0) return "default";
    return lastHitRef.current ? "pointer" : "default";
  }, []);
  useEffect(() => {
    const isFormTarget = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        t.tagName === "BUTTON" ||
        t.isContentEditable);
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || isFormTarget(e.target)) return;
      e.preventDefault();
      spaceRef.current = true;
      applyCursor(computeCursor());
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      spaceRef.current = false;
      applyCursor(computeCursor());
    };
    const blur = () => {
      spaceRef.current = false;
      applyCursor(computeCursor());
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [applyCursor, computeCursor]);
  const gestureRef = useRef<{
    moved: boolean;
    space: boolean;
    mode: "pan" | "node";
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    lastY: number;
    pinchD: number;
    lastMidX: number;
    lastMidY: number;
  } | null>(null);

  const localPos = (e: React.PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    cancelAnimationFrame(animRef.current);
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    const p = localPos(e);
    pointersRef.current.set(e.pointerId, p);
    applyCursor(computeCursor());
    if (pointersRef.current.size === 1) {
      const t = tRef.current;
      const claimed =
        !spaceRef.current &&
        dragStartRef.current?.(
          (p.x - t.tx) / t.scale,
          (p.y - t.ty) / t.scale,
        ) === true;
      gestureRef.current = {
        moved: claimed,
        space: spaceRef.current,
        mode: claimed ? "node" : "pan",
        startX: p.x,
        startY: p.y,
        startTime: Date.now(),
        lastX: p.x,
        lastY: p.y,
        pinchD: 0,
        lastMidX: p.x,
        lastMidY: p.y,
      };
      if (claimed) requestDraw();
    } else if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const g = gestureRef.current;
      if (a && b && g) {
        if (g.mode === "node") {
          // A second finger turns the gesture into a pinch: cancel the
          // node drag without assigning anything.
          dragCancelRef.current?.();
          g.mode = "pan";
          requestDraw();
        }
        g.moved = true;
        onGestureStartRef.current?.();
        g.pinchD = Math.hypot(a.x - b.x, a.y - b.y);
        g.lastMidX = (a.x + b.x) / 2;
        g.lastMidY = (a.y + b.y) / 2;
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = localPos(e);
    const t = tRef.current;
    // Hover tracking runs even with no button pressed (mouse), so views
    // can reveal name labels for whatever is under the pointer.
    const hit =
      onHoverRef.current?.((p.x - t.tx) / t.scale, (p.y - t.ty) / t.scale) ===
      true;
    lastHitRef.current = hit;
    applyCursor(computeCursor());
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, p);
    const g = gestureRef.current;
    if (!g) return;
    if (pointersRef.current.size === 1) {
      if (g.mode === "node") {
        dragMoveRef.current?.((p.x - t.tx) / t.scale, (p.y - t.ty) / t.scale);
        requestDraw();
        g.lastX = p.x;
        g.lastY = p.y;
        return;
      }
      if (!g.moved && Math.hypot(p.x - g.startX, p.y - g.startY) > 7) {
        g.moved = true;
        onGestureStartRef.current?.();
      }
      if (g.moved) {
        t.tx += p.x - g.lastX;
        t.ty += p.y - g.lastY;
        requestDraw();
      }
      g.lastX = p.x;
      g.lastY = p.y;
    } else if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      if (!a || !b) return;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.pinchD > 0 && d > 0) {
        const wx = (midX - t.tx) / t.scale;
        const wy = (midY - t.ty) / t.scale;
        t.scale = clampScale(t.scale * Math.pow(d / g.pinchD, 1.6));
        t.tx = midX - wx * t.scale;
        t.ty = midY - wy * t.scale;
      }
      t.tx += midX - g.lastMidX;
      t.ty += midY - g.lastMidY;
      g.pinchD = d;
      g.lastMidX = midX;
      g.lastMidY = midY;
      requestDraw();
    }
  };

  const onPointerEnd = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    const wasSingle = pointersRef.current.size === 1;
    pointersRef.current.delete(e.pointerId);
    if (wasSingle && g) {
      const p = localPos(e);
      const t = tRef.current;
      const wx = (p.x - t.tx) / t.scale;
      const wy = (p.y - t.ty) / t.scale;
      if (e.type === "pointercancel" && g.mode === "node") {
        dragCancelRef.current?.();
        requestDraw();
      } else if (g.mode === "node") {
        dragEndRef.current?.(wx, wy);
        requestDraw();
      } else if (!g.moved && !g.space && Date.now() - g.startTime < 500) {
        onTapRef.current(wx, wy, g.startX, g.startY);
      }
    }
    if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      applyCursor(computeCursor());
    } else if (pointersRef.current.size === 1) {
      const [rp] = [...pointersRef.current.values()];
      if (rp) {
        gestureRef.current = {
          moved: true,
          space: spaceRef.current,
          mode: "pan",
          startX: rp.x,
          startY: rp.y,
          startTime: Date.now(),
          lastX: rp.x,
          lastY: rp.y,
          pinchD: 0,
          lastMidX: rp.x,
          lastMidY: rp.y,
        };
      }
    }
  };

  // Zoom slider: log-scale across the full clamp range, centred on the
  // canvas centre, kept in sync with buttons / wheel / pinch through
  // the same transform + zoomRatio state.
  const fsNow = fitScaleRef.current || 1;
  const rMin = 0.15 / fsNow;
  const rMax = 10 / fsNow;
  const sliderVal = Math.max(
    0,
    Math.min(
      1000,
      Math.round(
        (1000 * (Math.log(Math.max(rMin, zoomRatio)) - Math.log(rMin))) /
          (Math.log(rMax) - Math.log(rMin)),
      ),
    ),
  );
  const onSlider = (e: React.ChangeEvent<HTMLInputElement>) => {
    cancelAnimationFrame(animRef.current);
    const t01 = Number(e.target.value) / 1000;
    const fs = fitScaleRef.current;
    const { w, h } = sizeRef.current;
    if (!fs || !w || !h) return;
    const lo = 0.15 / fs;
    const hi = 10 / fs;
    const ratio = Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * t01);
    const t = tRef.current;
    const cx = w / 2;
    const cy = h / 2;
    const wx = (cx - t.tx) / t.scale;
    const wy = (cy - t.ty) / t.scale;
    const scale = clampScale(fs * ratio);
    tRef.current = { scale, tx: cx - wx * scale, ty: cy - wy * scale };
    requestDraw();
  };

  return (
    <div ref={wrapRef} className="absolute inset-0">
      <canvas
        ref={canvasRef}
        className="block h-full w-full touch-none"
        role="img"
        aria-label={ariaLabel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onPointerLeave={() => {
          onHoverEndRef.current?.();
          lastHitRef.current = false;
          applyCursor(computeCursor());
        }}
        onDoubleClick={fitAnimated}
      />
      <div className="pointer-events-none absolute bottom-2 left-2 z-10 hidden rounded-md bg-white/70 px-2 py-0.5 text-[11px] text-[var(--dim)] sm:block">
        空白鍵＋拖曳平移
      </div>
      <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-white/85 p-1 shadow-sm backdrop-blur">
        <button
          type="button"
          aria-label="放大"
          onClick={() => zoomBy(1.5)}
          className="flex h-8 w-8 items-center justify-center rounded-md text-lg leading-none"
        >
          ＋
        </button>
        <button
          type="button"
          aria-label="縮小"
          onClick={() => zoomBy(1 / 1.5)}
          className="flex h-8 w-8 items-center justify-center rounded-md text-lg leading-none"
        >
          －
        </button>
        <input
          type="range"
          min={0}
          max={1000}
          value={sliderVal}
          onChange={onSlider}
          onPointerDown={() => onGestureStartRef.current?.()}
          aria-label="縮放比例滑桿"
          aria-valuetext={`${zoomPct}%`}
          className="w-16 sm:w-24"
        />
        <button
          type="button"
          aria-label="回到全景"
          onClick={fitAnimated}
          className="rounded-md px-2.5 py-1 text-sm"
        >
          全景
        </button>
        <span
          className="min-w-11 pr-1.5 text-right text-xs tabular-nums text-[var(--dim)]"
          aria-label={`目前縮放 ${zoomPct}%`}
        >
          {zoomPct}%
        </span>
      </div>
    </div>
  );
}

/* ---------------- App ---------------- */

export function App() {
  const queryClient = useQueryClient();
  const dataset = useQuery({ queryKey: ["dataset"], queryFn: () => api.getDataset({}) });
  const sourceQuery = useQuery({
    queryKey: ["datasetSource"],
    queryFn: () => api.getDatasetSource({}),
  });
  const realData = dataset.data;
  // Demo data lives only in the browser (demoData.ts) and is never stored;
  // "real" mode shows only what a real archive import produced.
  const [mode, setMode] = useState<"demo" | "real">("demo");
  // Demo scale: 1000 by default; 5000 / 20000 are opt-in stress tiers
  // generated lazily (and cached) by demoData.getStressDemo.
  // Scale switcher is no longer shown; the demo stays at 1000.
  const [demoScale] = useState<1000 | StressScale>(1000);
  const demoBundle = useMemo(
    () =>
      demoScale === 1000
        ? { dataset: DEMO_DATASET, clusters: DEMO_CLUSTERS, posts: DEMO_POSTS }
        : getStressDemo(demoScale),
    [demoScale],
  );
  activeDemoClusters = demoBundle.clusters;
  const data: Dataset | undefined =
    mode === "demo" ? demoBundle.dataset : realData;

  const [view, setView] = useState<
    "graph" | "bubbles" | "rank" | "circles" | "posts"
  >("graph");
  const [weights, setWeights] = useState<Weights>(loadWeights);
  useEffect(() => {
    try {
      localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights));
    } catch {
      // Storage unavailable — weights just won't persist.
    }
  }, [weights]);
  // Single timeline cursor (a month index). Scores are computed over the
  // trailing 12 months ending at the cursor month, so dragging the cursor
  // scrubs through history and playback is just the cursor advancing.
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState<"slow" | "normal" | "fast">(
    "normal",
  );
  const [selected, setSelected] = useState<string | null>(null);
  // Screen-space anchor of the tapped node/bubble for the tooltip detail
  // (graph/bubbles only); null when the selection came from a list view.
  const [anchor, setAnchor] = useState<{ x: number; y: number; r: number } | null>(
    null,
  );
  const [settingsSection, setSettingsSection] = useState<
    "data" | "weights" | "quick" | "import" | "avatars" | "backup" | "clear" | null
  >(null);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);

  // Month bounds and per-month totals come straight from the stored
  // monthly aggregates of whichever dataset is on screen.
  const monthBounds = useMemo(() => {
    let min: number | null = null;
    let max: number | null = null;
    if (data?.hasData) {
      for (const f of data.friends) {
        for (const m of f.months) {
          const idx = monthIdxOf(m.year, m.month);
          min = min === null ? idx : Math.min(min, idx);
          max = max === null ? idx : Math.max(max, idx);
        }
      }
    }
    return { min, max };
  }, [data]);

  const monthlyTotals = useMemo(() => {
    const map = new Map<number, number>();
    if (data?.hasData) {
      for (const f of data.friends) {
        for (const m of f.months) {
          const idx = monthIdxOf(m.year, m.month);
          map.set(
            idx,
            (map.get(idx) ?? 0) +
              m.likes + m.comments + m.msgSent + m.msgReceived + m.wall,
          );
        }
      }
    }
    return map;
  }, [data]);

  useEffect(() => {
    if (monthBounds.max !== null && cursor === null) {
      setCursor(monthBounds.max);
    }
  }, [monthBounds, cursor]);

  // Switching data source resets the selection and parks the cursor on
  // the new dataset's latest month.
  useEffect(() => {
    setSelected(null);
    setPlaying(false);
    setCursor(monthBounds.max ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, demoScale]);

  // The post-analysis view has no timeline — stop playback there so the
  // cursor doesn't keep advancing invisibly behind it.
  useEffect(() => {
    if (view === "posts") setPlaying(false);
    setAnchor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // Playback: the cursor advances one month per tick until the end.
  // The default tick is a slow 900ms per month so each month's state is
  // actually readable; the user can switch to 慢 (1500ms) or 快 (450ms)
  // in the timeline bar. The views' ease time (~150–250ms) settles well
  // inside even the fastest tick, so motion never piles up.
  useEffect(() => {
    if (!playing || monthBounds.max === null) return;
    const maxIdx = monthBounds.max;
    const tickMs = playSpeed === "slow" ? 1500 : playSpeed === "fast" ? 450 : 900;
    const id = window.setInterval(() => {
      setCursor((prev) => {
        if (prev === null) return prev;
        const next = prev + 1;
        if (next > maxIdx) {
          setPlaying(false);
          return maxIdx;
        }
        return next;
      });
    }, tickMs);
    return () => window.clearInterval(id);
  }, [playing, monthBounds, playSpeed]);

  // EVERY friend is in the display set, always: friends with no counted
  // interaction in the window ride along with score 0 and render as the
  // smallest dots / bubbles, so the full view really shows everyone
  // (顯示 N / N 人）and nobody silently disappears while scrubbing.
  const scored = useMemo<ScoredFriend[]>(() => {
    if (!data?.hasData || cursor === null || monthBounds.min === null) return [];
    const from = Math.max(monthBounds.min, cursor - 11);
    const out: ScoredFriend[] = [];
    for (const friend of data.friends) {
      const s = scoreFriend(friend.months, from, cursor, weights);
      out.push(
        s
          ? { ...s, name: friend.name }
          : {
              name: friend.name,
              likes: 0,
              comments: 0,
              msgSent: 0,
              msgReceived: 0,
              messages: 0,
              wall: 0,
              score: 0,
            },
      );
    }
    return out.sort((a, b) => b.score - a.score);
  }, [data, cursor, monthBounds, weights]);

  // When each friendship began, as a month index: the archive's friended
  // timestamp when present, else the first month with any recorded
  // interaction (same fallback as the friend history chart). Null when
  // neither exists. The graph's territory pills use this to count how
  // many of a circle's members had already become friends by the
  // cursor month, so the count accumulates over time like the user
  // expects instead of always showing the final total.
  const sinceIdxOf = useMemo(() => {
    const m = new Map<string, number | null>();
    if (!data?.hasData) return m;
    for (const f of data.friends) {
      if (f.friendSinceMs != null) {
        m.set(f.name, monthIdxOfMs(f.friendSinceMs));
        continue;
      }
      let first: number | null = null;
      for (const mo of f.months) {
        const total =
          mo.likes + mo.comments + mo.msgSent + mo.msgReceived + mo.wall +
          (mo.groupMsg ?? 0) + (mo.tagged ?? 0);
        if (total <= 0) continue;
        const idx = monthIdxOf(mo.year, mo.month);
        first = first === null ? idx : Math.min(first, idx);
      }
      m.set(f.name, first);
    }
    return m;
  }, [data]);

  // Friend-network analysis over the WHOLE dataset (not just the selected
  // period, so colors and counts stay stable while the timeline plays):
  // - neighbors: who is linked to whom → a friend's neighbor count is the
  //   "共同朋友" count (in real mode these links are estimated from
  //   archive signals — co-commenting and shared group threads — they are
  //   NOT Facebook's official mutual-friend data).
  // - communityOf: 小圈圈 assignment. Demo data carries its authored
  //   clusters; imported data gets label-propagation community detection
  //   over the estimated links.
  const network = useMemo(() => {
    const neighbors = new Map<string, Set<string>>();
    const communityOf = new Map<string, number>();
    const communitySizes = new Map<number, number>();
    if (!data?.hasData) return { neighbors, communityOf, communitySizes };
    const names = new Set(data.friends.map((f) => f.name));
    for (const f of data.friends) neighbors.set(f.name, new Set());
    for (const e of data.edges) {
      if (!names.has(e.a) || !names.has(e.b) || e.a === e.b) continue;
      neighbors.get(e.a)?.add(e.b);
      neighbors.get(e.b)?.add(e.a);
    }
    if (mode === "demo") {
      for (const f of data.friends) {
        communityOf.set(f.name, demoBundle.clusters[f.name] ?? -1);
      }
    } else {
      // Deterministic label propagation: each friend adopts the most
      // common label among their linked friends, ~24 rounds.
      const sorted = data.friends.map((f) => f.name).sort();
      const label = new Map<string, number>(sorted.map((n, i) => [n, i]));
      for (let iter = 0; iter < 24; iter++) {
        let changed = false;
        for (const n of sorted) {
          const ns = neighbors.get(n);
          if (!ns || ns.size === 0) continue;
          const counts = new Map<number, number>();
          for (const m of ns) {
            const l = label.get(m) ?? 0;
            counts.set(l, (counts.get(l) ?? 0) + 1);
          }
          let best = label.get(n) ?? 0;
          let bestC = -1;
          for (const [l, c] of counts) {
            if (c > bestC || (c === bestC && l < best)) {
              best = l;
              bestC = c;
            }
          }
          if (best !== label.get(n)) {
            label.set(n, best);
            changed = true;
          }
        }
        if (!changed) break;
      }
      const groups = new Map<number, string[]>();
      for (const n of sorted) {
        const l = label.get(n) ?? 0;
        const g = groups.get(l) ?? [];
        g.push(n);
        groups.set(l, g);
      }
      // Largest communities get their own color/slot; the rest (mostly
      // lone friends) share one misc bucket.
      const bySize = [...groups.values()].sort((a, b) => b.length - a.length);
      bySize.forEach((members, idx) => {
        const c = idx < 8 ? idx : -1;
        for (const n of members) communityOf.set(n, c);
      });
    }
    for (const c of communityOf.values()) {
      communitySizes.set(c, (communitySizes.get(c) ?? 0) + 1);
    }
    return { neighbors, communityOf, communitySizes };
  }, [data, mode, demoBundle]);

  /* ---- Circles （小圈圈）: manual circles, auto-circle names, and
     multi-memberships （主圈子＋附加圈子）. Real mode persists in the DB;
     demo mode persists in localStorage. Manual circles live at
     community indices MANUAL_BASE + position so colors and labels share
     the community machinery. A friend's PRIMARY circle decides the
     graph territory/color and the post-analysis bucket; secondary
     circles are extra memberships shown as dots / listings. */
  const circlesQuery = useQuery({
    queryKey: ["circles"],
    queryFn: () => api.listCircles({}),
    enabled: mode === "real",
  });
  const autoNamesQuery = useQuery({
    queryKey: ["autoCircleNames"],
    queryFn: () => api.listAutoCircleNames({}),
    enabled: mode === "real",
  });
  const membershipsQuery = useQuery({
    queryKey: ["memberships"],
    queryFn: () => api.getMemberships({}),
    enabled: mode === "real",
  });
  // Imported real friend photos: URLs from the server feed the shared
  // photo registry every view renders from.
  const avatarsQuery = useQuery({
    queryKey: ["avatars"],
    queryFn: () => api.getAvatars({}),
    enabled: mode === "real",
  });
  usePhotoTick();
  useEffect(() => {
    if (mode !== "real" || !avatarsQuery.data) return;
    const wanted = new Set<string>();
    for (const a of avatarsQuery.data.avatars) {
      wanted.add(a.friendName);
      setPhotoImage(a.friendName, a.url);
    }
    for (const name of [...photoImages.keys()]) {
      if (!wanted.has(name)) dropPhotoImage(name);
    }
  }, [avatarsQuery.data, mode]);
  const [demoCircleState, setDemoCircleState] = useState<DemoCircleState>(
    loadDemoCircles,
  );
  useEffect(() => {
    try {
      window.localStorage.setItem(
        DEMO_CIRCLES_KEY,
        JSON.stringify(demoCircleState),
      );
    } catch {
      // Storage unavailable — demo circles just won't persist.
    }
  }, [demoCircleState]);

  const manualCircles = useMemo<{ id: string; name: string }[]>(() => {
    if (mode === "demo") return demoCircleState.circles;
    return circlesQuery.data?.circles ?? [];
  }, [mode, demoCircleState, circlesQuery.data]);

  const circleIndexById = useMemo(
    () => new Map(manualCircles.map((c, i) => [c.id, MANUAL_BASE + i])),
    [manualCircles],
  );

  // Custom names for automatic communities (user-renamed 圈子）.
  const autoCircleNames = useMemo(() => {
    const m = new Map<number, string>();
    if (mode === "demo") {
      for (const [k, v] of Object.entries(demoCircleState.autoNames)) {
        m.set(Number(k), v);
      }
    } else {
      for (const r of autoNamesQuery.data?.names ?? []) m.set(r.index, r.name);
    }
    return m;
  }, [mode, demoCircleState, autoNamesQuery.data]);

  // Membership overrides, unified across modes. Keys pointing at a
  // since-deleted manual circle are dropped here so nothing dangles.
  const membershipOverrides = useMemo(() => {
    const out = new Map<string, MembershipOverride>();
    const valid = (k: CircleKey) =>
      k.startsWith("auto:") ||
      (k.startsWith("manual:") && circleIndexById.has(k.slice(7)));
    const put = (friend: string, o: MembershipOverride) => {
      const primary = o.primary && valid(o.primary) ? o.primary : null;
      const secondary = o.secondary.filter(
        (k) => valid(k) && k !== primary,
      );
      if (primary || secondary.length > 0) out.set(friend, { primary, secondary });
    };
    if (mode === "demo") {
      for (const [friend, o] of Object.entries(demoCircleState.memberships)) {
        put(friend, o);
      }
    } else {
      const grouped = new Map<string, MembershipOverride>();
      for (const r of membershipsQuery.data?.memberships ?? []) {
        const o = grouped.get(r.friendName) ?? { primary: null, secondary: [] };
        if (r.role === "primary") o.primary = r.circleKey;
        else o.secondary.push(r.circleKey);
        grouped.set(r.friendName, o);
      }
      for (const [friend, o] of grouped) put(friend, o);
    }
    return out;
  }, [mode, demoCircleState, membershipsQuery.data, circleIndexById]);

  // Resolve a circle key to its community index (graph color / label).
  const keyIndex = useCallback(
    (key: CircleKey): number => {
      if (key.startsWith("manual:")) {
        return circleIndexById.get(key.slice(7)) ?? MANUAL_BASE;
      }
      return Number(key.slice(5)) || 0;
    },
    [circleIndexById],
  );

  // A friend's full membership: primary key (override or computed auto)
  // plus secondary keys.
  const membershipOf = useCallback(
    (friend: string): { primary: CircleKey; secondary: CircleKey[] } => {
      const o = membershipOverrides.get(friend);
      const primary =
        o?.primary ?? autoKey(network.communityOf.get(friend) ?? -1);
      const secondary = (o?.secondary ?? []).filter((k) => k !== primary);
      return { primary, secondary };
    },
    [membershipOverrides, network],
  );

  // Effective community = each friend's PRIMARY circle. This is what the
  // graph, post analysis and neglected view consume — one bucket per
  // friend, so nothing is ever double-counted.
  const effectiveCommunity = useMemo(() => {
    const communityOf = new Map<string, number>();
    const sizes = new Map<number, number>();
    for (const f of data?.friends ?? []) {
      const idx = keyIndex(membershipOf(f.name).primary);
      communityOf.set(f.name, idx);
      sizes.set(idx, (sizes.get(idx) ?? 0) + 1);
    }
    return { communityOf, sizes };
  }, [data, keyIndex, membershipOf]);

  // Secondary memberships as community indices, for the graph's dots.
  const secondaryIndicesOf = useMemo(() => {
    const m = new Map<string, number[]>();
    for (const f of data?.friends ?? []) {
      const secs = membershipOf(f.name).secondary.map(keyIndex);
      if (secs.length > 0) m.set(f.name, secs);
    }
    return m;
  }, [data, keyIndex, membershipOf]);

  const communityLabel = useCallback(
    (c: number): string => {
      if (c >= MANUAL_BASE) {
        return manualCircles[c - MANUAL_BASE]?.name ?? "自訂群組";
      }
      const custom = autoCircleNames.get(c);
      if (custom) return custom;
      if (c < 0) return "零星往來";
      // Demo clusters carry authored fictional names; real imports get
      // neutral numbers — a name is never invented for the user's data.
      return mode === "demo"
        ? (DEMO_CLUSTER_LABELS[c] ?? `圈子 ${c + 1}`)
        : `圈子 ${c + 1}`;
    },
    [manualCircles, mode, autoCircleNames],
  );

  const keyLabel = useCallback(
    (key: CircleKey): string => communityLabel(keyIndex(key)),
    [communityLabel, keyIndex],
  );

  const invalidateCircles = () => {
    queryClient.invalidateQueries({ queryKey: ["circles"] });
    queryClient.invalidateQueries({ queryKey: ["memberships"] });
    queryClient.invalidateQueries({ queryKey: ["autoCircleNames"] });
  };
  const createCircleMut = useMutation({
    mutationFn: (args: { id: string; name: string }) => api.createCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const renameCircleMut = useMutation({
    mutationFn: (args: { id: string; name: string }) => api.renameCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const deleteCircleMut = useMutation({
    mutationFn: (args: { id: string }) => api.deleteCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const setAutoNameMut = useMutation({
    mutationFn: async (args: { index: number; name: string | null }) =>
      args.name === null
        ? await api.resetAutoCircleName({ index: args.index })
        : await api.setAutoCircleName({ index: args.index, name: args.name }),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const setPrimaryMut = useMutation({
    mutationFn: (args: { friendName: string; circleKey: CircleKey | null }) =>
      api.setPrimaryCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const addSecondaryMut = useMutation({
    mutationFn: (args: { friendName: string; circleKey: CircleKey }) =>
      api.addSecondaryCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const removeSecondaryMut = useMutation({
    mutationFn: (args: { friendName: string; circleKey: CircleKey }) =>
      api.removeSecondaryCircle(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });
  const clearMembershipsMut = useMutation({
    mutationFn: (args: { friendName: string }) => api.clearMemberships(args),
    onError: () => {},
    onSettled: invalidateCircles,
  });

  const newCircleId = () =>
    `c-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

  const handleCreateCircle = (name: string) => {
    const id = newCircleId();
    if (mode === "demo") {
      setDemoCircleState((s) => ({
        ...s,
        circles: [...s.circles, { id, name }],
      }));
    } else {
      createCircleMut.mutate({ id, name });
    }
  };
  const handleRenameCircle = (id: string, name: string) => {
    if (mode === "demo") {
      setDemoCircleState((s) => ({
        ...s,
        circles: s.circles.map((c) => (c.id === id ? { ...c, name } : c)),
      }));
    } else {
      renameCircleMut.mutate({ id, name });
    }
  };
  const handleDeleteCircle = (id: string) => {
    if (mode === "demo") {
      setDemoCircleState((s) => {
        const key = manualKey(id);
        const memberships: Record<string, MembershipOverride> = {};
        for (const [friend, o] of Object.entries(s.memberships)) {
          const primary = o.primary === key ? null : o.primary;
          const secondary = o.secondary.filter((k) => k !== key);
          if (primary || secondary.length > 0) {
            memberships[friend] = { primary, secondary };
          }
        }
        return {
          ...s,
          circles: s.circles.filter((c) => c.id !== id),
          memberships,
        };
      });
    } else {
      deleteCircleMut.mutate({ id });
    }
  };
  const handleRenameAutoCircle = (index: number, name: string | null) => {
    if (mode === "demo") {
      setDemoCircleState((s) => {
        const autoNames = { ...s.autoNames };
        if (name === null) delete autoNames[String(index)];
        else autoNames[String(index)] = name;
        return { ...s, autoNames };
      });
    } else {
      setAutoNameMut.mutate({ index, name });
    }
  };

  // Membership mutations, demo mode: rewrite the friend's override in
  // local state (the persistence effect saves it to localStorage).
  const demoMembership = (
    friendName: string,
    fn: (o: MembershipOverride) => MembershipOverride | null,
  ) => {
    setDemoCircleState((s) => {
      const cur = s.memberships[friendName] ?? { primary: null, secondary: [] };
      const next = fn(cur);
      const memberships = { ...s.memberships };
      if (
        next === null ||
        (next.primary === null && next.secondary.length === 0)
      ) {
        delete memberships[friendName];
      } else {
        memberships[friendName] = next;
      }
      return { ...s, memberships };
    });
  };

  // Move a friend's MAIN circle. Passing the key of their computed
  // automatic community (or null) clears the override instead.
  const handleSetPrimary = (friendName: string, key: CircleKey | null) => {
    const auto = autoKey(network.communityOf.get(friendName) ?? -1);
    const effective = key === null || key === auto ? null : key;
    if (mode === "demo") {
      demoMembership(friendName, (o) => ({
        primary: effective,
        secondary: o.secondary.filter((k) => k !== effective),
      }));
    } else {
      setPrimaryMut.mutate({ friendName, circleKey: effective });
    }
  };
  const handleAddSecondary = (friendName: string, key: CircleKey) => {
    if (membershipOf(friendName).primary === key) return;
    if (mode === "demo") {
      demoMembership(friendName, (o) => ({
        ...o,
        secondary: o.secondary.includes(key)
          ? o.secondary
          : [...o.secondary, key],
      }));
    } else {
      addSecondaryMut.mutate({ friendName, circleKey: key });
    }
  };
  const handleRemoveSecondary = (friendName: string, key: CircleKey) => {
    if (mode === "demo") {
      demoMembership(friendName, (o) => ({
        ...o,
        secondary: o.secondary.filter((k) => k !== key),
      }));
    } else {
      removeSecondaryMut.mutate({ friendName, circleKey: key });
    }
  };
  const handleClearMembership = (friendName: string) => {
    if (mode === "demo") {
      demoMembership(friendName, () => null);
    } else {
      clearMembershipsMut.mutate({ friendName });
    }
  };

  // ---- Backup export / import of the user's manual edits ----
  const [pendingBackup, setPendingBackup] = useState<BackupData | null>(null);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const importBackupMut = useMutation({
    mutationFn: async (payload: {
      manualCircles: { id: string; name: string }[];
      autoNames: { index: number; name: string }[];
      memberships: {
        friendName: string;
        primary: string | null;
        secondary: string[];
      }[];
    }) => await api.importBackup(payload),
  });

  const handleExportBackup = () => {
    const backup: BackupData = {
      app: "fb-friend-graph-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      weights,
      manualCircles,
      autoCircleNames: Object.fromEntries(autoCircleNames),
      memberships: Object.fromEntries(membershipOverrides),
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "fb-friend-graph-backup.json";
    a.click();
    URL.revokeObjectURL(url);
    setBackupNote("備份已下載：圈子命名、自訂群組、圈子歸屬與權重設定。");
  };

  const handleBackupFile = async (file: File) => {
    const parsed = parseBackup(await file.text());
    if (!parsed) {
      setBackupNote("這不是有效的備份檔。");
      setPendingBackup(null);
      return;
    }
    setBackupNote(null);
    setPendingBackup(parsed);
  };

  const handleApplyBackup = () => {
    const b = pendingBackup;
    if (!b) return;
    setWeights(b.weights);
    if (mode === "demo") {
      setDemoCircleState({
        circles: b.manualCircles,
        autoNames: b.autoCircleNames,
        memberships: b.memberships,
      });
      setPendingBackup(null);
      setBackupNote("備份已還原（示範模式存於本機瀏覽器）。");
    } else {
      importBackupMut.mutate(
        {
          manualCircles: b.manualCircles,
          autoNames: Object.entries(b.autoCircleNames).map(([k, name]) => ({
            index: Number(k),
            name,
          })),
          memberships: Object.entries(b.memberships).map(
            ([friendName, o]) => ({
              friendName,
              primary: o.primary,
              secondary: o.secondary,
            }),
          ),
        },
        {
          onSuccess: () => {
            setPendingBackup(null);
            setBackupNote("備份已還原（真實模式存於頁面資料庫）。");
          },
          onError: () => setBackupNote("還原失敗，請再試一次。"),
        },
      );
    }
  };

  // Circles page groups: every friend appears in their primary circle
  // （主） and in each secondary circle （附加）. Counts include both;
  // activity counts each member once per group they belong to.
  const scoreByName = useMemo(
    () => new Map(scored.map((f) => [f.name, f.score])),
    [scored],
  );
  const groupsByKey = useMemo(() => {
    const map = new Map<
      CircleKey,
      { primary: string[]; secondary: string[] }
    >();
    if (data?.hasData) {
      for (const f of data.friends) {
        const m = membershipOf(f.name);
        const g = map.get(m.primary) ?? { primary: [], secondary: [] };
        g.primary.push(f.name);
        map.set(m.primary, g);
        for (const k of m.secondary) {
          const gs = map.get(k) ?? { primary: [], secondary: [] };
          gs.secondary.push(f.name);
          map.set(k, gs);
        }
      }
    }
    return map;
  }, [data, membershipOf]);

  const autoGroups = useMemo<CircleGroupView[]>(() => {
    const indices = new Set<number>();
    for (const key of groupsByKey.keys()) {
      if (key.startsWith("auto:")) indices.add(Number(key.slice(5)) || 0);
    }
    // Every computed community shows, even if everyone was moved out.
    for (const c of network.communityOf.values()) indices.add(c);
    return [...indices]
      .map((index) => {
        const g = groupsByKey.get(autoKey(index)) ?? {
          primary: [],
          secondary: [],
        };
        const members: GroupMember[] = [
          ...g.primary.map((name) => ({ name, role: "primary" as const })),
          ...g.secondary.map((name) => ({ name, role: "secondary" as const })),
        ];
        return {
          key: autoKey(index),
          index,
          label: communityLabel(index),
          named: autoCircleNames.has(index),
          members,
          activity: members.reduce(
            (sum, m) => sum + (scoreByName.get(m.name) ?? 0),
            0,
          ),
        };
      })
      .sort((a, b) => b.members.length - a.members.length);
  }, [groupsByKey, network, communityLabel, autoCircleNames, scoreByName]);

  const manualGroupsView = useMemo<CircleGroupView[]>(
    () =>
      manualCircles.map((c, i) => {
        const g = groupsByKey.get(manualKey(c.id)) ?? {
          primary: [],
          secondary: [],
        };
        const members: GroupMember[] = [
          ...g.primary.map((name) => ({ name, role: "primary" as const })),
          ...g.secondary.map((name) => ({ name, role: "secondary" as const })),
        ];
        return {
          key: manualKey(c.id),
          id: c.id,
          index: MANUAL_BASE + i,
          label: c.name,
          named: true,
          members,
          activity: members.reduce(
            (sum, m) => sum + (scoreByName.get(m.name) ?? 0),
            0,
          ),
        };
      }),
    [manualCircles, groupsByKey, scoreByName],
  );

  // Every circle as a pick-list entry (for member menus / detail card).
  const allCircleOptions = useMemo(
    () => [
      ...autoGroups.map((g) => ({ key: g.key, label: g.label })),
      ...manualGroupsView.map((g) => ({ key: g.key, label: g.label })),
    ],
    [autoGroups, manualGroupsView],
  );

  // Posts for the analysis view: demo posts are generated locally; real
  // posts come from the imported archive (own post text + responders).
  const postViews = useMemo<PostView[]>(() => {
    if (mode === "demo") return demoBundle.posts;
    return (realData?.posts ?? []).map((p) => ({
      id: `real-${p.id}`,
      ts: p.ts,
      text: p.text,
      topics: extractTopics(p.text),
      responders: p.responders,
    }));
  }, [mode, demoBundle, realData]);


  useEffect(() => {
    try {
      if (!localStorage.getItem(TOUR_STORAGE_KEY)) setTourOpen(true);
    } catch {
      // Storage unavailable — the tour can still be opened from the button.
    }
  }, []);

  useEffect(() => {
    if (!tourOpen) return;
    const id: TourStepId = TOUR_STEPS[tourStep]?.id ?? "demo";
    if (id === "demo") {
      setMode("demo");
      setView("graph");
      setSettingsSection(null);
    } else if (id === "import") {
      setSettingsSection("quick");
    } else if (id === "avatars") {
      setSettingsSection("avatars");
    } else if (id === "weights") {
      setSettingsSection("weights");
    }
  }, [tourOpen, tourStep]);

  const closeTour = (done: boolean) => {
    setTourOpen(false);
    try {
      localStorage.setItem(TOUR_STORAGE_KEY, done ? "done" : "skipped");
    } catch {
      // Ignore.
    }
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["dataset"] });
  const clear = useMutation({
    mutationFn: () => api.clearDataset({}),
    onError: () => {},
    onSettled: invalidate,
  });
  const [confirmClear, setConfirmClear] = useState(false);

  // The two canvas views show at most the 1000 closest friends (Kevin
  // Kelly's 1000 true fans is plenty); ranking and search always cover
  // everyone. Zero-score friends fill the remaining slots by mutual
  // count so the cap never hides a well-connected friend.
  const chartFriends = useMemo(() => {
    const head = scored.filter((f) => f.score > 0);
    const tail = scored
      .filter((f) => f.score <= 0)
      .sort(
        (a, b) =>
          (network.neighbors.get(b.name)?.size ?? 0) -
          (network.neighbors.get(a.name)?.size ?? 0),
      );
    return [...head, ...tail].slice(0, 1000);
  }, [scored, network]);

  if (dataset.isPending && mode === "real") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] text-[var(--dim)]">
        <SafeAreaTopScrim backgroundColor="#ffffff" />
        載入中…
      </div>
    );
  }

  if (mode === "real" && (dataset.error || !realData)) {
    return (
      <div className="min-h-dvh bg-[var(--bg)] px-4 py-10 text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="#ffffff" />
        <p>資料載入失敗。</p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="rounded-md bg-[var(--accent)] px-5 py-2 font-medium text-[var(--on-accent)]"
            onClick={() => dataset.refetch()}
          >
            重新載入
          </button>
          <button
            type="button"
            className="rounded-md border border-[var(--border)] px-5 py-2"
            onClick={() => setMode("demo")}
          >
            先看示範資料
          </button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] text-[var(--dim)]">
        <SafeAreaTopScrim backgroundColor="#ffffff" />
        載入中…
      </div>
    );
  }

  // 我的資料 before any import: the same app shell (header, tabs, 更多,
  // timeline) with a 暫無資料 content area — never a different page.
  const isEmpty = mode === "real" && !data.hasData;
  const to = cursor ?? monthBounds.max ?? 0;
  const from = Math.max(monthBounds.min ?? to, to - 11);
  const selectedFriend = data.friends.find((f) => f.name === selected) ?? null;
  const selectedScore = scored.find((f) => f.name === selected) ?? null;
  // Friend detail: a tooltip beside the tapped node in the two canvas
  // views; inline under the row on 好友; a full-screen modal on 小圈圈;
  // a bottom/right card everywhere else.
  const detailAsTooltip =
    (view === "graph" || view === "bubbles") && anchor !== null && !playing;
  const detailInline = view === "rank";
  const detailModal = view === "circles";
  const detailFor = (name: string) => {
    const friend = data.friends.find((f) => f.name === name) ?? null;
    const score = scored.find((f) => f.name === name) ?? null;
    if (!friend || !score) return null;
    return {
      name: friend.name,
      months: friend.months,
      profileUrl: friend.profileUrl ?? null,
      friendSinceMs: friend.friendSinceMs ?? null,
      maxIdx: monthBounds.max ?? to,
      isDemo: mode === "demo",
      weights,
      scored: score,
      rank: scored.findIndex((f) => f.name === friend.name) + 1,
      edges: data.edges,
      mutualCount: network.neighbors.get(friend.name)?.size ?? 0,
      community: effectiveCommunity.communityOf.get(friend.name) ?? -1,
      communityLabel: communityLabel(
        effectiveCommunity.communityOf.get(friend.name) ?? -1,
      ),
      communitySize:
        effectiveCommunity.sizes.get(
          effectiveCommunity.communityOf.get(friend.name) ?? -1,
        ) ?? 1,
      membership: membershipOf(friend.name),
      autoKeyValue: autoKey(network.communityOf.get(friend.name) ?? -1),
      circleOptions: allCircleOptions,
      keyLabel,
      autoLabel: communityLabel(network.communityOf.get(friend.name) ?? -1),
      onSetPrimary: (key: CircleKey | null) => handleSetPrimary(friend.name, key),
      onAddSecondary: (key: CircleKey) => handleAddSecondary(friend.name, key),
      onRemoveSecondary: (key: CircleKey) =>
        handleRemoveSecondary(friend.name, key),
      onSelect: setSelected,
      onClose: () => {
        setSelected(null);
        setAnchor(null);
      },
    };
  };
  const detailProps = selected ? detailFor(selected) : null;

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="#ffffff" />

      {/* Fixed header: identity + view tabs; secondary controls live in
          the collapsible 更多 panel so nothing floats over the content. */}
      <header className="z-20 shrink-0 border-b border-[var(--border)] bg-white/95 px-3 pb-2.5 pt-2.5 backdrop-blur sm:px-5">
        <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2">
          <span className="logo-wordmark min-w-0 truncate text-[22px] sm:text-[26px]">
            Friends-1000
          </span>
          <div
            className="seg order-last grid w-full grid-cols-5 lg:order-none lg:inline-flex lg:w-auto"
            role="tablist"
            aria-label="檢視方式"
            data-tour="tabs"
          >
            {(
              [
                ["graph", "關係圖"],
                ["bubbles", "親近好友"],
                ["rank", "好友"],
                ["circles", "小圈圈"],
                ["posts", "貼文分析"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={view === key}
                className="seg-btn min-w-0 truncate px-1 py-1.5 text-[13px] lg:px-3.5 lg:text-sm"
                onClick={() => setView(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn-ghost ml-auto shrink-0 px-3 py-1 text-sm"
            onClick={() => {
              setTourStep(0);
              setTourOpen(true);
            }}
          >
            教學
          </button>
          <button
            type="button"
            className="btn-ghost shrink-0 px-3.5 py-1 text-sm"
            aria-expanded={settingsSection !== null}
            onClick={() => setSettingsSection((current) => (current ? null : "data"))}
          >
            設定
          </button>
        </div>
      </header>
      {settingsSection && (
        <SettingsDialog
          section={settingsSection === "clear" && mode !== "real" ? "data" : settingsSection}
          onSection={(next) => setSettingsSection(next)}
          onClose={() => setSettingsSection(null)}
          showClear={mode === "real"}
        >
          {settingsSection === "data" && (
            <div className="space-y-3">
              <ModeToggle
                mode={mode}
                hasReal={realData?.hasData ?? false}
                onChange={setMode}
              />
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                示範是虛構資料，可以先看版面。我的資料只存在這台瀏覽器，換裝置要再匯入。
              </p>
            </div>
          )}
          {settingsSection === "weights" && (
            <WeightsPanel weights={weights} onChange={setWeights} />
          )}
          {settingsSection === "quick" && (
            <QuickImportCard
              hasData={realData?.hasData ?? false}
              onImported={() => {
                invalidate();
                setMode("real");
                setCursor(null);
                setSelected(null);
              }}
            />
          )}
          {settingsSection === "import" && (
            <ImportCard
              onImported={() => {
                invalidate();
                setMode("real");
                setSettingsSection(null);
                setCursor(null);
                setSelected(null);
              }}
            />
          )}
          {settingsSection === "avatars" && (
            <AvatarImportCard
              friends={data.friends.map((f) => ({
                name: f.name,
                profileUrl: f.profileUrl ?? null,
              }))}
              isDemo={mode === "demo"}
              onImported={() =>
                queryClient.invalidateQueries({ queryKey: ["avatars"] })
              }
            />
          )}
          {settingsSection === "backup" && (
            <div className="space-y-3 text-sm">
              <p className="leading-relaxed text-[var(--dim)]">
                備份只含圈子命名、自訂群組、圈子歸屬和權重，不含 Facebook 互動統計。
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost px-3.5 py-1.5" onClick={handleExportBackup}>
                  匯出備份
                </button>
                <label className="btn-ghost min-h-8 px-3.5 py-1.5">
                  匯入備份
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    aria-label="匯入備份檔"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void handleBackupFile(f);
                    }}
                  />
                </label>
              </div>
              {pendingBackup ? (
                <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <p className="leading-relaxed">
                    備份內容：自訂群組 {pendingBackup.manualCircles.length} 個、圈子命名{" "}
                    {Object.keys(pendingBackup.autoCircleNames).length} 個、
                    {Object.keys(pendingBackup.memberships).length} 位朋友的圈子歸屬與權重設定。還原會覆蓋目前的修改。
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      className="btn-primary px-3.5 py-1.5"
                      onClick={handleApplyBackup}
                      disabled={importBackupMut.isPending}
                    >
                      {importBackupMut.isPending ? "還原中…" : "確認還原"}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost px-3.5 py-1.5"
                      onClick={() => setPendingBackup(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                backupNote && <p className="text-[var(--dim)]">{backupNote}</p>
              )}
            </div>
          )}
          {settingsSection === "clear" && mode === "real" && (
            <div className="space-y-3 text-sm">
              <p className="leading-relaxed text-[var(--dim)]">
                清除這台瀏覽器裡的「我的資料」、頭像和圈子修改。示範資料不受影響。
              </p>
              {confirmClear ? (
                <button
                  type="button"
                  className="btn-primary px-3.5 py-1.5"
                  onClick={() => {
                    clear.mutate();
                    setConfirmClear(false);
                    setSelected(null);
                    setCursor(null);
                  }}
                >
                  確定清除？
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-ghost px-3.5 py-1.5 text-[var(--dim)]"
                  disabled={isEmpty}
                  onClick={() => setConfirmClear(true)}
                >
                  清除我的資料
                </button>
              )}
            </div>
          )}
        </SettingsDialog>
      )}
      {mode === "real" && sourceQuery.data?.kind === "quick" && (
        <p className="shrink-0 border-b border-[var(--border)] bg-[#e7f3ff] px-3 py-2 text-center text-xs leading-relaxed text-[var(--text)] sm:text-sm">
          近期預覽，不是完整歷史。這是 Muse 下載的近期匯出，可能不完整。官方匯出到了，用「設定 → 匯入封存」會取代這份預覽。
        </p>
      )}

      {/* Content area: fully below the header, never covered by it. */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {isEmpty ? (
          <NoDataState
            onImport={() => setSettingsSection("import")}
            onQuick={() => setSettingsSection("quick")}
          />
        ) : (
          <>
        {view === "graph" &&
          (scored.length === 0 ? (
            <EmptyViz />
          ) : (
            <GraphCanvas
              key={`${mode}-${demoScale}`}
              ownerName={data.ownerName ?? "我"}
              friends={chartFriends}
              edges={data.edges}
              neighbors={network.neighbors}
              communityOf={effectiveCommunity.communityOf}
              secondaryOf={secondaryIndicesOf}
              selected={selected}
              onSelect={setSelected}
              onAnchor={setAnchor}
              onDismiss={() => setSelected(null)}
              playing={playing}
              communityLabelOf={communityLabel}
              sinceIdxOf={sinceIdxOf}
              cursorIdx={cursor ?? 0}
            />
          ))}
        {view === "bubbles" &&
          (scored.length === 0 ? (
            <EmptyViz />
          ) : (
            <BubbleCanvas
              key={`${mode}-${demoScale}`}
              friends={chartFriends}
              selected={selected}
              onSelect={setSelected}
              onAnchor={setAnchor}
              onDismiss={() => setSelected(null)}
              playing={playing}
              communityOf={effectiveCommunity.communityOf}
            />
          ))}
        {view === "rank" && (
          <FriendsView
            scored={scored}
            rawFriends={data.friends}
            weights={weights}
            cursorIdx={to}
            minIdx={monthBounds.min}
            neighbors={network.neighbors}
            communityOf={effectiveCommunity.communityOf}
            selected={selected}
            onSelect={setSelected}
            renderDetail={(name) =>
              detailProps && detailProps.name === name ? (
                <FriendDetail variant="inline" {...detailProps} />
              ) : null
            }
          />
        )}
        {view === "circles" && (
          <CirclesView
            manualGroups={manualGroupsView}
            autoGroups={autoGroups}
            allFriends={scored}
            circleOptions={allCircleOptions}
            membershipOf={membershipOf}
            primaryOverrideOf={(friend) =>
              membershipOverrides.get(friend)?.primary ?? null
            }
            isDemo={mode === "demo"}
            onCreate={handleCreateCircle}
            onRename={handleRenameCircle}
            onDelete={handleDeleteCircle}
            onRenameAuto={handleRenameAutoCircle}
            onSetPrimary={handleSetPrimary}
            onAddSecondary={handleAddSecondary}
            onRemoveSecondary={handleRemoveSecondary}
            onClearMembership={handleClearMembership}
            onSelectFriend={setSelected}
            cursorIdx={to}
            sinceIdxOf={sinceIdxOf}
          />
        )}
        {view === "posts" && (
          <PostAnalysis
            posts={postViews}
            communityOf={effectiveCommunity.communityOf}
            labelOf={communityLabel}
            isDemo={mode === "demo"}
            renderFriend={(name, open) => {
              const props = detailFor(name);
              if (!props) {
                return (
                  <p className="p-6 text-sm text-[var(--dim)]">
                    找不到這位朋友的互動資料。
                  </p>
                );
              }
              return (
                <FriendDetail
                  variant="inline"
                  {...props}
                  onSelect={open}
                  onClose={() => open("")}
                  hideClose
                />
              );
            }}
          />
        )}
          </>
        )}

        {!isEmpty && view === "graph" && mode === "real" && !selectedFriend && (
          <p className="pointer-events-none absolute bottom-3 left-3 z-10 max-w-[70vw] rounded-md border border-[var(--border)] bg-white/85 px-3 py-1 text-[11px] leading-snug text-[var(--dim)] shadow-sm backdrop-blur">
            朋友連帶與共同朋友為封存訊號推估（同貼文留言、共同群組對話），非 Facebook 官方數據
          </p>
        )}

        {!isEmpty && !detailInline && !detailModal && selectedFriend && selectedScore && detailProps && (
          <>
            {detailAsTooltip && anchor ? (
              <DetailTooltip anchor={anchor}>
                <FriendDetail variant="tooltip" {...detailProps} />
              </DetailTooltip>
            ) : (
              <div className="anim-rise absolute inset-x-3 bottom-3 z-20 max-h-[54%] overflow-y-auto rounded-[var(--radius)] shadow-xl sm:inset-x-auto sm:right-3 sm:w-[340px] sm:max-h-[72%]">
                <FriendDetail variant="card" {...detailProps} />
              </div>
            )}
          </>
        )}
        {!isEmpty && detailModal && detailProps && (
          <FriendDetailModal onClose={() => setSelected(null)}>
            <FriendDetail variant="inline" {...detailProps} hideClose />
          </FriendDetailModal>
        )}
      </div>

      {/* The month timeline only belongs to views driven by the time
          cursor （關係圖／泡泡圖／排行榜／小圈圈／被忽略）. Post analysis
          has its own year/month granularity and no cursor — no footer
          there, the content uses the full height. */}
      {view !== "posts" && (
        <Timeline
          minIdx={monthBounds.min ?? from}
          maxIdx={monthBounds.max ?? to}
          cursor={to}
          playing={playing}
          speed={playSpeed}
          onSpeedChange={setPlaySpeed}
          totals={monthlyTotals}
          empty={isEmpty || monthBounds.max === null}
          onTogglePlay={() => {
            if (!playing && cursor !== null && monthBounds.max !== null && cursor >= monthBounds.max) {
              setCursor(monthBounds.min ?? 0);
            }
            setPlaying((v) => !v);
          }}
          onSeek={(idx) => {
            setPlaying(false);
            setCursor(idx);
          }}
        />
      )}
      {tourOpen && (
        <Tour step={tourStep} onStep={setTourStep} onClose={closeTour} />
      )}
    </div>
  );
}

/* ---------------- Demo / real mode toggle ---------------- */

function ModeToggle({
  mode,
  hasReal,
  onChange,
}: {
  mode: "demo" | "real";
  hasReal: boolean;
  onChange: (m: "demo" | "real") => void;
}) {
  return (
    <div className="seg" role="tablist" aria-label="資料來源">
      {(
        [
          ["demo", "示範"],
          ["real", hasReal ? "我的資料" : "我的資料"],
        ] as const
      ).map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={mode === key}
          aria-label={key === "demo" ? "示範資料" : label}
          className={`rounded-md px-3.5 py-1 text-sm font-medium ${
            mode === key
              ? "bg-[var(--accent)] text-white shadow-sm"
              : "text-[var(--dim)] hover:bg-white hover:text-[var(--text)]"
          }`}
          onClick={() => onChange(key)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/* ---------------- Import ---------------- */

/* ---------------- Friend avatars: bookmarklet + pack import -------- */

/* The bookmarklet runs on facebook.com in the USER's own logged-in
   browser: it scrolls the friends list to load every card, reads each
   card's name / profile URL / photo, shrinks photos to 100×100 data
   URLs (falling back to the raw photo URL when CORS blocks the canvas),
   and downloads avatars.json. Nothing is uploaded anywhere — the file
   only exists once the user imports it here. Written as a plain string
   so the bundler can never transform it into something else. */
const BOOKMARKLET_CODE = `(function(){
if (window.__fbAv) { return; }
window.__fbAv = 1;
var box = document.createElement('div');
box.style.cssText = 'position:fixed;z-index:2147483647;top:14px;right:14px;width:300px;background:#ffffff;color:#050505;border:1px solid #ced0d4;border-radius:12px;padding:14px 16px;font:14px/1.55 system-ui,sans-serif;box-shadow:0 10px 34px rgba(0,0,0,0.22)';
box.innerHTML = '<b>FB 朋友頭像擷取</b><div id="fbavS" style="margin-top:6px">準備中…</div><div style="margin-top:6px;color:#65676b;font-size:12px">全程只在你的瀏覽器進行，完成後自動下載 avatars.json。點這個框可取消。</div>';
document.body.appendChild(box);
var cancelled = false;
box.addEventListener('click', function(){ cancelled = true; });
function st(t){ var e = document.getElementById('fbavS'); if (e) { e.textContent = t; } }
function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
var SECTIONS = {friends:1,groups:1,events:1,watch:1,marketplace:1,gaming:1,pages:1,bookmarks:1,help:1,settings:1,notifications:1,messages:1,photo:1,stories:1,reel:1,reels:1,video:1,videos:1,search:1,home:1,login:1,sharer:1,dialog:1,plugins:1,people:1,public:1,profile:1,me:1};
function keyOf(href){
  try {
    var u = new URL(href);
    if (!/(^|\\.)facebook\\.com$/.test(u.hostname)) { return null; }
    var id = u.searchParams.get('id');
    if (u.pathname.indexOf('profile.php') >= 0 && id) { return 'id:' + id; }
    var seg = u.pathname.replace(/^\\/+|\\/+$/g, '');
    if (!seg || seg.indexOf('/') >= 0) { return null; }
    if (SECTIONS[seg.toLowerCase()]) { return null; }
    return 'u:' + seg.toLowerCase();
  } catch (e) { return null; }
}
function cleanUrl(href){
  try {
    var u = new URL(href);
    var id = u.searchParams.get('id');
    if (u.pathname.indexOf('profile.php') >= 0 && id) { return 'https://www.facebook.com/profile.php?id=' + id; }
    return 'https://www.facebook.com' + u.pathname.replace(/\\/+$/, '');
  } catch (e) { return href; }
}
function toData(src){
  return new Promise(function(resolve){
    var im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = function(){
      try {
        var s = Math.min(im.naturalWidth, im.naturalHeight);
        if (!s) { resolve(src); return; }
        var c = document.createElement('canvas');
        c.width = 100; c.height = 100;
        var x = c.getContext('2d');
        x.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, 100, 100);
        resolve(c.toDataURL('image/jpeg', 0.85));
      } catch (e) { resolve(src); }
    };
    im.onerror = function(){ resolve(src); };
    im.src = src;
  });
}
function done(t){
  st(t);
  window.__fbAv = 0;
  setTimeout(function(){ box.remove(); }, 14000);
}
async function main(){
  st('捲動載入朋友清單中…');
  var lastH = 0, stable = 0;
  while (!cancelled && stable < 4) {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await sleep(1100);
    var h = document.documentElement.scrollHeight;
    if (h === lastH) { stable++; } else { stable = 0; lastH = h; }
  }
  window.scrollTo(0, 0);
  if (cancelled) { done('已取消'); return; }
  var seen = new Map();
  var imgs = document.querySelectorAll('img');
  for (var i = 0; i < imgs.length; i++) {
    var img = imgs[i];
    var a = img.closest('a[href]');
    if (!a) { continue; }
    var key = keyOf(a.href);
    if (!key || seen.has(key)) { continue; }
    var name = (img.getAttribute('alt') || a.getAttribute('aria-label') || a.textContent || '').trim();
    var src = img.currentSrc || img.src;
    if (!name || !src) { continue; }
    seen.set(key, { name: name, profileUrl: cleanUrl(a.href), avatarSrc: src });
  }
  var list = Array.from(seen.values());
  if (list.length === 0) {
    done('沒有找到朋友卡片。請先打開 facebook.com 的朋友清單頁（facebook.com/friends/list），再點一次書籤。');
    return;
  }
  var out = [];
  for (var j = 0; j < list.length; j++) {
    if (cancelled) { done('已取消'); return; }
    st('擷取頭像中… ' + (j + 1) + ' / ' + list.length);
    var av = await toData(list[j].avatarSrc);
    out.push({ name: list[j].name, profileUrl: list[j].profileUrl, avatar: av });
  }
  var blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  var u = URL.createObjectURL(blob);
  var dl = document.createElement('a');
  dl.href = u;
  dl.download = 'avatars.json';
  document.body.appendChild(dl);
  dl.click();
  dl.remove();
  setTimeout(function(){ URL.revokeObjectURL(u); }, 5000);
  done('完成：共 ' + out.length + ' 位朋友，avatars.json 已下載。回到關係圖頁面，用「朋友頭像」匯入這個檔案即可。');
}
main();
})();`;

const BOOKMARKLET_HREF = `javascript:${encodeURIComponent(BOOKMARKLET_CODE)}`;

interface AvatarPackEntry {
  name: string;
  profileUrl: string;
  avatar: string;
}

/* Stable identity key for a Facebook profile URL: numeric id when the
   URL is profile.php?id=…, otherwise the lowercase username segment.
   Used to match avatar-pack entries to friends — URL/id first, name
   second (exactly the priority the import reports). */
const FB_SECTIONS = new Set([
  "friends", "groups", "events", "watch", "marketplace", "gaming",
  "pages", "bookmarks", "help", "settings", "notifications", "messages",
  "photo", "stories", "reel", "reels", "video", "videos", "search",
  "home", "login", "sharer", "dialog", "plugins", "people", "public",
  "profile", "me",
]);
function profileKeyOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)facebook\.com$/.test(u.hostname)) return null;
    const id = u.searchParams.get("id");
    if (u.pathname.includes("profile.php") && id) return `id:${id}`;
    const seg = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!seg || seg.includes("/")) return null;
    if (FB_SECTIONS.has(seg.toLowerCase())) return null;
    return `u:${seg.toLowerCase()}`;
  } catch {
    return null;
  }
}

interface AvatarMatch {
  entry: AvatarPackEntry;
  friendName: string;
}
interface AvatarConflict {
  entry: AvatarPackEntry;
  candidates: string[];
}

function AvatarImportCard({
  friends,
  isDemo,
  onImported,
}: {
  friends: { name: string; profileUrl: string | null }[];
  isDemo: boolean;
  onImported: () => void;
}) {
  const [report, setReport] = useState<{
    matched: AvatarMatch[];
    conflicts: AvatarConflict[];
    unmatched: number;
    duplicates: number;
  } | null>(null);
  const [resolutions, setResolutions] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  const onFile = async (file: File) => {
    setError("");
    setResult("");
    setReport(null);
    setResolutions({});
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setError("檔案不是有效的 JSON。請選 bookmarklet 下載的 avatars.json。");
      return;
    }
    if (!Array.isArray(parsed)) {
      setError("avatars.json 格式不正確（應為陣列）。");
      return;
    }
    const entries: AvatarPackEntry[] = [];
    for (const raw of parsed) {
      if (
        typeof raw === "object" &&
        raw !== null &&
        typeof (raw as { name?: unknown }).name === "string" &&
        typeof (raw as { avatar?: unknown }).avatar === "string"
      ) {
        const e = raw as { name: string; profileUrl?: unknown; avatar: string };
        entries.push({
          name: e.name,
          profileUrl: typeof e.profileUrl === "string" ? e.profileUrl : "",
          avatar: e.avatar,
        });
      }
    }
    if (entries.length === 0) {
      setError("檔案裡沒有可用的頭像資料。");
      return;
    }
    // Matching: profile URL/id first, then unique name. A name shared
    // by several friends is a conflict the user resolves by hand.
    const byKey = new Map<string, string>();
    const byName = new Map<string, string[]>();
    for (const f of friends) {
      const k = profileKeyOf(f.profileUrl);
      if (k && !byKey.has(k)) byKey.set(k, f.name);
      const list = byName.get(f.name) ?? [];
      list.push(f.name);
      byName.set(f.name, list);
    }
    const claimed = new Set<string>();
    const matched: AvatarMatch[] = [];
    const conflicts: AvatarConflict[] = [];
    let unmatched = 0;
    let duplicates = 0;
    for (const entry of entries) {
      const k = profileKeyOf(entry.profileUrl);
      const viaKey = k ? byKey.get(k) : undefined;
      if (viaKey) {
        if (claimed.has(viaKey)) duplicates++;
        else {
          claimed.add(viaKey);
          matched.push({ entry, friendName: viaKey });
        }
        continue;
      }
      const cands = byName.get(entry.name) ?? [];
      if (cands.length === 1 && cands[0]) {
        if (claimed.has(cands[0])) duplicates++;
        else {
          claimed.add(cands[0]);
          matched.push({ entry, friendName: cands[0] });
        }
      } else if (cands.length > 1) {
        conflicts.push({ entry, candidates: cands });
      } else {
        unmatched++;
      }
    }
    setReport({ matched, conflicts, unmatched, duplicates });
  };

  const confirmImport = async () => {
    if (!report) return;
    const final: AvatarMatch[] = [...report.matched];
    report.conflicts.forEach((c, i) => {
      const pick = resolutions[i];
      if (pick) final.push({ entry: c.entry, friendName: pick });
    });
    if (final.length === 0) {
      setError("沒有可匯入的對應。");
      return;
    }
    if (isDemo) {
      // Demo friends are fictional people: run the matching and report
      // it, but never dress a fictional friend in a real person's face.
      setResult(
        `示範模式只測試對應邏輯：${final.length} 位可對應、${report.unmatched} 位對應不到、${report.duplicates} 位重複。真實頭像不會套用到虛構朋友身上；切換到「我的資料」再匯入才會真正存入。`,
      );
      return;
    }
    setBusy(true);
    setError("");
    let ok = 0;
    let failed = 0;
    // Resolve every entry to image bytes first: data URLs decode
    // directly; bare URLs (the bookmarklet's CORS fallback) are fetched
    // — a failed fetch counts as a failure, never a silent skip.
    const payload: { friendName: string; dataBase64: string; mimeType: "image/jpeg" | "image/png" | "image/webp" }[] = [];
    for (const m of final) {
      const av = m.entry.avatar;
      const dataMatch = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(av);
      if (dataMatch) {
        payload.push({
          friendName: m.friendName,
          dataBase64: dataMatch[2] ?? "",
          mimeType: dataMatch[1] as "image/jpeg" | "image/png" | "image/webp",
        });
        continue;
      }
      try {
        const res = await fetch(av);
        if (!res.ok) throw new Error("fetch failed");
        const blob = await res.blob();
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(new Error("read failed"));
          r.readAsDataURL(blob);
        });
        const dm = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
        if (!dm) throw new Error("not an image");
        payload.push({
          friendName: m.friendName,
          dataBase64: dm[2] ?? "",
          mimeType: dm[1] as "image/jpeg" | "image/png" | "image/webp",
        });
      } catch {
        failed++;
      }
    }
    for (let i = 0; i < payload.length; i += 100) {
      try {
        const r = await api.importAvatars({
          entries: payload.slice(i, i + 100),
        });
        ok += r.stored;
      } catch {
        failed += Math.min(100, payload.length - i);
      }
    }
    setBusy(false);
    setResult(
      `匯入完成：成功 ${ok} 位、失敗 ${failed} 位。成功者的真頭像會出現在關係圖、親近好友、好友、小圈圈與明細；其餘維持姓名首字頭像。`,
    );
    if (ok > 0) onImported();
  };

  return (
    <section className="rounded-[var(--radius)] border border-[var(--border)] bg-white p-4">
      <h3 className="font-display text-base font-bold">朋友真頭像</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-[var(--dim)]">
        <li>
          把這個連結拖到瀏覽器書籤列：
          <a
            ref={(el) => {
              // React blocks javascript: URLs in props (it swaps in a
              // throwing stub), so the bookmarklet href is set directly
              // on the DOM node — the only way a drag-to-bookmarks-bar
              // link can work.
              if (el) el.setAttribute("href", BOOKMARKLET_HREF);
            }}
            onClick={(e) => e.preventDefault()}
            title="拖到書籤列，不要直接點"
            className="mx-1 inline-block rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--on-accent)]"
          >
            抓 FB 朋友頭像
          </a>
          （拖到書籤列，不要直接點）
        </li>
        <li>
          在電腦瀏覽器登入 Facebook，打開朋友清單頁（facebook.com/friends/list），點書籤列的連結，等它跑完、下載 avatars.json。
        </li>
        <li>回到這裡，選那個 avatars.json 匯入。</li>
      </ol>
      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
        擷取與對應全程只在你自己的瀏覽器本機完成，不上傳到任何地方；頭像只在你按下「確認匯入」後才存進這個頁面。
      </p>
      <label className="mt-3 inline-block cursor-pointer rounded-md border border-[var(--border)] px-4 py-1.5 text-sm">
        選擇 avatars.json
        <input
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="選擇 avatars.json 頭像包"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = "";
          }}
        />
      </label>
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--accent)]">
          {error}
        </p>
      )}
      {report && (
        <div className="mt-3 border-t border-[var(--border)] pt-3 text-sm">
          <p>
            對應結果：可直接匯入 <b>{report.matched.length}</b> 位
            {report.conflicts.length > 0 &&
              `、同名衝突 ${report.conflicts.length} 位待確認`}
            {report.unmatched > 0 && `、對應不到 ${report.unmatched} 位`}
            {report.duplicates > 0 && `、重複 ${report.duplicates} 位已略過`}
            。
          </p>
          {report.conflicts.map((c, i) => (
            <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
              <span>
                「{c.entry.name}」有 {c.candidates.length} 位同名朋友：
              </span>
              <select
                aria-label={`同名衝突 ${c.entry.name} 的對應朋友`}
                value={resolutions[i] ?? ""}
                onChange={(e) =>
                  setResolutions((s) => ({ ...s, [i]: e.target.value }))
                }
                className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-white px-3 py-1 text-sm"
              >
                <option value="">跳過這位</option>
                {c.candidates.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <button
            type="button"
            disabled={busy}
            className="mt-3 rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            onClick={() => void confirmImport()}
          >
            {busy ? "匯入中…" : "確認匯入"}
          </button>
        </div>
      )}
      {result && <p className="mt-2 text-sm">{result}</p>}
    </section>
  );
}

const SETTINGS_ITEMS = [
  ["data", "資料"],
  ["weights", "權重"],
  ["quick", "快速匯入"],
  ["import", "匯入封存"],
  ["avatars", "朋友頭像"],
  ["backup", "備份"],
  ["clear", "清除"],
] as const;

type SettingsSection = (typeof SETTINGS_ITEMS)[number][0];

const SETTINGS_TOUR: Partial<Record<SettingsSection, string>> = {
  weights: "weights",
  quick: "quick",
  import: "import",
  avatars: "avatars",
};

function SettingsDialog({
  section,
  onSection,
  onClose,
  showClear,
  children,
}: {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onClose: () => void;
  showClear: boolean;
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const title = SETTINGS_ITEMS.find(([id]) => id === section)?.[1] ?? "設定";
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const items = SETTINGS_ITEMS.filter(([id]) => showClear || id !== "clear");
  return createPortal(
    <div
      className="anim-fade fixed inset-0 z-50 flex items-end justify-center bg-[#050505]/45 p-2 backdrop-blur-[2px] sm:items-center sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="設定"
        className="anim-rise flex h-[min(680px,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-white text-[var(--text)] shadow-2xl sm:flex-row"
        onClick={(e) => e.stopPropagation()}
      >
        <nav
          aria-label="設定選項"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)] p-2 sm:w-44 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r"
        >
          {items.map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-tour={SETTINGS_TOUR[id]}
              aria-current={section === id ? "page" : undefined}
              className={`shrink-0 rounded-lg px-3 py-2 text-left text-sm sm:w-full ${
                section === id
                  ? "bg-white font-medium shadow-sm"
                  : "text-[var(--dim)] hover:bg-white/70"
              }`}
              onClick={() => onSection(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-5 py-4">
            <h2 className="min-w-0 flex-1 font-display text-xl font-bold">{title}</h2>
            <button
              ref={closeRef}
              type="button"
              aria-label="關閉設定"
              className="btn-icon h-9 w-9"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function QuickImportCard({
  hasData,
  onImported,
}: {
  hasData: boolean;
  onImported: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [replaceOk, setReplaceOk] = useState(false);
  const [copied, setCopied] = useState(false);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(MUSE_PROMPT);
      setCopied(true);
    } catch {
      setCopied(false);
      setError("無法複製。請選取下方提示詞，自行複製給 Muse。");
    }
  };

  const onFile = async (file: File) => {
    setError("");
    setStatus("");
    if (hasData && !replaceOk) {
      setError("這會取代目前的「我的資料」。勾選確認後再選一次檔案。");
      return;
    }
    setBusy(true);
    try {
      const parsed = await parseArchive([file], setStatus);
      setStatus("解析完成，正在儲存…");
      await api.importDataset({
        ownerName: parsed.ownerName,
        friends: parsed.friends,
        edges: parsed.edges,
        posts: parsed.posts,
      });
      await api.setDatasetSource({
        kind: "quick",
        scrapedAt: Date.now(),
        note: "Muse 近期匯出，不是完整歷史",
      });
      queryClient.invalidateQueries({ queryKey: ["dataset"] });
      queryClient.invalidateQueries({ queryKey: ["datasetSource"] });
      setStatus(
        `已匯入 Muse 近期匯出：${parsed.friends.length} 位朋友、${parsed.posts.length} 則貼文。這不是完整歷史。`,
      );
      onImported();
    } catch (e) {
      setStatus("");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        官方匯出還沒到時，把提示詞交給已連接 Facebook 的 Muse，請它下載近期匯出檔。只讀你自己的資料，不要用瀏覽器翻頁抓。檔案只留在這台瀏覽器，不是完整歷史。
      </p>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-[var(--dim)]">
        <li>按「複製提示詞」，貼給 Muse。</li>
        <li>等 Muse 下載 facebook-quick-export.zip。</li>
        <li>回到這個視窗，選那個 ZIP。</li>
      </ol>
      <button type="button" className="btn-primary mt-3 px-4 py-1.5 text-sm" onClick={() => void copyPrompt()}>
        {copied ? "已複製" : "複製提示詞給 Muse"}
      </button>
      <textarea
        readOnly
        value={MUSE_PROMPT}
        aria-label="給 Muse 的提示詞"
        className="mt-3 h-36 w-full resize-y rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 text-xs leading-relaxed"
      />
      {hasData && (
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={replaceOk}
            onChange={(e) => setReplaceOk(e.target.checked)}
          />
          <span>我知道這會取代目前的「我的資料」。之後用官方 ZIP 匯入，會再改成完整歷史。</span>
        </label>
      )}
      <label className="btn-ghost mt-3 inline-flex cursor-pointer px-4 py-1.5 text-sm">
        {busy ? "匯入中…" : "選擇 Muse 下載的 ZIP"}
        <input
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          aria-label="選擇 Muse 下載的匯出檔"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void onFile(f);
          }}
        />
      </label>
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--accent)]">{error}</p>
      )}
      {status && <p className="mt-2 text-sm">{status}</p>}
    </section>
  );
}

function ImportCard({ onImported }: { onImported: () => void }) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const save = useMutation({
    mutationFn: (parsed: ParsedDataset) =>
      api.importDataset({
        ownerName: parsed.ownerName,
        friends: parsed.friends,
        edges: parsed.edges,
        posts: parsed.posts,
      }),
    onSuccess: () => {
      setBusy(false);
      setStatus("");
      queryClient.invalidateQueries({ queryKey: ["dataset"] });
      onImported();
    },
    onError: (e) => {
      setBusy(false);
      setError(`儲存失敗：${e instanceof Error ? e.message : String(e)}`);
    },
  });

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError("");
    setBusy(true);
    setStatus("正在開啟封存…");
    try {
      const parsed = await parseArchive(Array.from(files), setStatus);
      setStatus("解析完成，正在儲存…");
      save.mutate(parsed);
    } catch (e) {
      setBusy(false);
      setStatus("");
      setError(e instanceof Error ? e.message : "封存解析失敗，請確認檔案是否正確。");
    }
  };

  return (
    <section className="rounded-[var(--radius)] border border-[var(--border)] bg-white p-5 shadow-lg">
      <h2 className="font-display text-lg font-bold">匯入 Facebook 資料封存</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
        選 Facebook 匯出的 ZIP（免解壓）。只存互動次數統計，不存訊息原文。
      </p>
      <input
        ref={fileRef}
        type="file"
        accept=".zip,.json,application/zip,application/json"
        multiple
        className="hidden"
        aria-label="選擇 Facebook 資料封存檔案"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={busy}
        className="mt-3 rounded-md bg-[var(--accent)] px-6 py-2.5 font-medium text-[var(--on-accent)] disabled:opacity-50"
        onClick={() => fileRef.current?.click()}
      >
        {busy ? "處理中…" : "選擇封存檔案"}
      </button>
      {status && (
        <p role="status" className="mt-3 text-sm text-[var(--dim)]">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-[var(--accent)]">
          {error}
        </p>
      )}
    </section>
  );
}

/* ---------------- Weights ---------------- */

function WeightsPanel({
  weights,
  onChange,
}: {
  weights: Weights;
  onChange: (w: Weights) => void;
}) {
  const rows: { key: keyof Weights; label: string }[] = [
    { key: "comments", label: "留言" },
    { key: "messages", label: "訊息往來" },
    { key: "likes", label: "按讚／心情" },
    { key: "wall", label: "我主動互動" },
  ];
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-white p-4 shadow-lg">
      <div className="space-y-3">
        {rows.map(({ key, label }) => (
          <div key={key} className="flex items-center gap-3">
            <label htmlFor={`w-${key}`} className="w-20 shrink-0 text-sm font-medium">
              {label}
            </label>
            <input
              id={`w-${key}`}
              type="range"
              min={0}
              max={5}
              step={0.5}
              value={weights[key]}
              className="flex-1"
              onChange={(e) =>
                onChange({ ...weights, [key]: Number(e.target.value) })
              }
            />
            <span className="w-8 text-right text-sm text-[var(--dim)]">
              ×{weights[key]}
            </span>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="mt-3 text-sm text-[var(--dim)] underline"
        onClick={() => onChange(DEFAULT_WEIGHTS)}
      >
        回復預設
      </button>
    </div>
  );
}

/* ---------------- Timeline (fixed bottom bar, single cursor) -------- */

// One blue cursor, month-snapped. Dragging it scrubs history; the views
// show the trailing-12-months state at the cursor month, and playback is
// simply the cursor advancing month by month.
function Timeline({
  minIdx,
  maxIdx,
  cursor,
  playing,
  speed,
  onSpeedChange,
  totals,
  empty = false,
  onTogglePlay,
  onSeek,
}: {
  minIdx: number;
  maxIdx: number;
  cursor: number;
  playing: boolean;
  speed: "slow" | "normal" | "fast";
  onSpeedChange: (s: "slow" | "normal" | "fast") => void;
  totals: Map<number, number>;
  empty?: boolean;
  onTogglePlay: () => void;
  onSeek: (idx: number) => void;
}) {
  const span = Math.max(1, maxIdx - minIdx + 1);
  const maxTotal = Math.max(1, ...totals.values());
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const idxFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return minIdx;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.min(maxIdx, minIdx + Math.floor(ratio * span));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (empty) return;
    draggingRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onSeek(idxFromClientX(e.clientX));
  };

  // Center of a month cell, so the cursor sits on its month.
  const pctCenter = (idx: number) => ((idx - minIdx + 0.5) / span) * 100;
  const pct = (idx: number) => ((idx - minIdx) / span) * 100;
  const januries: number[] = [];
  const monthCells: number[] = [];
  if (!empty) {
    for (let idx = minIdx; idx <= maxIdx; idx++) {
      if (idx % 12 === 0) januries.push(idx);
      monthCells.push(idx);
    }
  }

  return (
    <footer
      className="shrink-0 border-t border-[var(--border)] bg-white px-3 pb-safe pt-2.5 sm:px-5"
      aria-label="時間軸"
    >
      <div className="mx-auto max-w-5xl">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            className="btn-primary h-10 w-10 shrink-0 p-0"
            aria-label={playing ? "暫停逐月播放" : "播放逐月變化"}
            disabled={empty}
            onClick={onTogglePlay}
          >
            {playing ? (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                <rect x="2.5" y="2" width="3" height="10" rx="1" fill="currentColor" />
                <rect x="8.5" y="2" width="3" height="10" rx="1" fill="currentColor" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                <path d="M4 2.2 L12 7 L4 11.8 Z" fill="currentColor" strokeLinejoin="round" />
              </svg>
            )}
          </button>
          <div className="shrink-0 font-display text-lg font-bold tabular-nums">
            {empty ? "—" : fmtMonth(cursor)}
          </div>
          <span className="hidden min-w-0 truncate text-xs text-[var(--dim)] min-[400px]:inline">
            {empty ? "暫無資料" : "截至此月・近一年"}
          </span>
          <div
            className="seg ml-auto shrink-0 p-0.5"
            role="group"
            aria-label="播放速度"
          >
            {(
              [
                ["slow", "慢"],
                ["normal", "一般"],
                ["fast", "快"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={speed === key}
                aria-label={`播放速度${label}`}
                disabled={empty}
                className="seg-btn min-h-7 px-2.5 py-0.5 text-xs"
                onClick={() => onSpeedChange(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div
          ref={trackRef}
          className={`relative mt-1 h-[3.6rem] touch-none select-none ${
            empty ? "cursor-not-allowed opacity-50" : "cursor-pointer"
          }`}
          role="group"
          aria-label="時間游標"
          onPointerDown={onPointerDown}
          onPointerMove={(e) => {
            if (draggingRef.current) onSeek(idxFromClientX(e.clientX));
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          {/* Monthly interaction volume, one small bar per month. Bars in
              the trailing-12-month window are full accent; earlier months
              are washed out, future months faintest. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex h-9 items-end gap-px">
            {monthCells.map((idx) => {
              const v = totals.get(idx) ?? 0;
              const cls =
                idx > cursor
                  ? "bg-[var(--dim)]/20"
                  : idx >= cursor - 11
                    ? "bg-[var(--accent)]/75"
                    : "bg-[var(--accent)]/25";
              return (
                <div key={idx} className="flex h-full min-w-0 flex-1 items-end">
                  <div
                    className={`w-full rounded-t-sm ${cls}`}
                    style={{ height: `${Math.max(4, (v / maxTotal) * 100)}%` }}
                  />
                </div>
              );
            })}
          </div>
          {/* January gridlines. */}
          {januries.map((idx) => (
            <div
              key={`grid-${idx}`}
              className="pointer-events-none absolute top-0 h-9 w-px bg-[var(--border)]"
              style={{ left: `${pct(idx)}%` }}
            />
          ))}
          {/* The single blue cursor: a line through the bars plus a
              chunky grip, month-snapped, with a wide touch target. */}
          {empty && (
            <div className="pointer-events-none absolute inset-x-0 top-[1.05rem] h-px bg-[var(--border)]" />
          )}
          {!empty && (<>
          <div
            className="pointer-events-none absolute top-0 h-9 w-0.5 -translate-x-1/2 bg-[var(--accent)]"
            style={{ left: `${pctCenter(cursor)}%` }}
          />
          <div
            role="slider"
            aria-label="時間游標月份"
            aria-valuemin={minIdx}
            aria-valuemax={maxIdx}
            aria-valuenow={cursor}
            aria-valuetext={fmtMonth(cursor)}
            className="absolute top-0 flex h-11 w-7 -translate-x-1/2 cursor-ew-resize items-start justify-center"
            style={{ left: `${pctCenter(cursor)}%` }}
          >
            <span className="mt-0.5 h-8 w-3 rounded-full border-2 border-white bg-[var(--accent)] shadow-md" />
          </div>
          </>)}
          {/* Year labels under each January tick; on long spans they are
              thinned to every other year so they stay readable. */}
          {januries
            .filter(
              (idx) =>
                span <= 96 ||
                (Math.floor(idx / 12) - Math.floor(minIdx / 12)) % 2 === 0,
            )
            .map((idx) => {
            const p = pct(idx);
            return (
              <span
                key={`year-${idx}`}
                className="pointer-events-none absolute top-10 text-[10px] tabular-nums text-[var(--dim)]"
                style={{
                  left: `${p}%`,
                  transform:
                    p < 4
                      ? "translateX(0)"
                      : p > 96
                        ? "translateX(-100%)"
                        : "translateX(-50%)",
                }}
              >
                {Math.floor(idx / 12)}
              </span>
            );
          })}
        </div>
      </div>
    </footer>
  );
}

/* ---------------- Relationship graph (Canvas) ---------------- */

interface PlacedNode {
  name: string;
  x: number;
  y: number;
  r: number;
  score: number;
  rank: number;
  // Target opacity for animated views (graph): inactive friends fade
  // back so the period's active core stands out. Optional — bubbles
  // manage their own opacity.
  alpha?: number;
}

/* Spatial-hash collision relaxation, shared by the layouts, the node
   transitions and the bubble physics. At 1000 friends an O(n²) pairwise
   pass is ~500k checks per iteration; bucketing items into grid cells
   sized to the largest diameter means each item only tests its ~8
   neighbours, so a pass is O(n). `factor` is the fraction of the overlap
   corrected per item per pass (0.5 = split the full overlap between the
   pair). Positions mutate in place; the grid is rebuilt every pass, so
   movement within a pass is approximate — passes converge regardless. */
interface Collidable {
  x: number;
  y: number;
  r: number;
}

function relaxCollisions<T extends Collidable>(
  items: T[],
  padding: number,
  passes: number,
  factor: number,
): void {
  if (items.length < 2) return;
  let maxR = 0;
  for (const it of items) maxR = Math.max(maxR, it.r);
  const cell = Math.max(24, maxR * 2 + padding);
  for (let pass = 0; pass < passes; pass++) {
    const grid = new Map<string, number[]>();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it) continue;
      const key = `${Math.floor(it.x / cell)},${Math.floor(it.y / cell)}`;
      const bucket = grid.get(key) ?? [];
      bucket.push(i);
      grid.set(key, bucket);
    }
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (!a) continue;
      const cx = Math.floor(a.x / cell);
      const cy = Math.floor(a.y / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const bucket = grid.get(`${gx},${gy}`);
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            const b = items[j];
            if (!b) continue;
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let d = Math.hypot(dx, dy);
            if (d < 0.01) {
              dx = 1;
              dy = 0;
              d = 1;
            }
            const minD = a.r + b.r + padding;
            if (d < minD) {
              const push = ((minD - d) / d) * factor;
              a.x -= dx * push;
              a.y -= dy * push;
              b.x += dx * push;
              b.y += dy * push;
            }
          }
        }
      }
    }
  }
}

/* ---- Scalable rendering helpers (tens of thousands of nodes) ---- */

// World-space rectangle currently visible through the canvas transform.
function visibleWorldRect(
  ctx: CanvasRenderingContext2D,
  t: Transform,
): { minX: number; minY: number; maxX: number; maxY: number } {
  // The ratio MUST come from the canvas itself, not devicePixelRatio:
  // an earlier playback mode rendered the stage at DPR 1, and assuming
  // the display DPR here halved the computed visible rect — every
  // node in the bottom/right half was culled, so whole circles and
  // most bubbles vanished only while playing. Deriving the ratio from
  // the backing store keeps culling correct at any render scale.
  const dpr =
    ctx.canvas.clientWidth > 0 ? ctx.canvas.width / ctx.canvas.clientWidth : 1;
  const w = ctx.canvas.width / dpr;
  const h = ctx.canvas.height / dpr;
  return {
    minX: -t.tx / t.scale,
    minY: -t.ty / t.scale,
    maxX: (w - t.tx) / t.scale,
    maxY: (h - t.ty) / t.scale,
  };
}

function inRect(
  x: number,
  y: number,
  r: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return x + r >= rect.minX && x - r <= rect.maxX && y + r >= rect.minY && y - r <= rect.maxY;
}

type ScreenCircle = { x: number; y: number; r: number };
type ScreenRect = { x: number; y: number; w: number; h: number };

function plateHitsCircle(
  x: number,
  y: number,
  w: number,
  h: number,
  c: ScreenCircle,
): boolean {
  const nx = Math.max(x, Math.min(c.x, x + w));
  const ny = Math.max(y, Math.min(c.y, y + h));
  return (nx - c.x) ** 2 + (ny - c.y) ** 2 < c.r * c.r;
}

function plateHitsRect(
  x: number,
  y: number,
  w: number,
  h: number,
  r: ScreenRect,
): boolean {
  return !(
    x + w <= r.x ||
    r.x + r.w <= x ||
    y + h <= r.y ||
    r.y + r.h <= y
  );
}

// Hover name plates sit on top of every avatar, and prefer a side that
// does not cover a neighbour. Crowded spots still draw last so the
// text is never hidden under a head or a count badge.
function placeNamePlate(
  sx: number,
  sy: number,
  sr: number,
  pw: number,
  ph: number,
  cw: number,
  ch: number,
  circles: ScreenCircle[],
  rects: ScreenRect[],
): { px: number; py: number } {
  const gap = 8;
  const raw: [number, number][] = [
    [sx - pw / 2, sy + sr + gap],
    [sx - pw / 2, sy - sr - ph - gap],
    [sx + sr + gap, sy - ph / 2],
    [sx - sr - pw - gap, sy - ph / 2],
    [sx + sr * 0.6, sy + sr + gap],
    [sx - pw - sr * 0.6, sy + sr + gap],
    [sx + sr * 0.6, sy - sr - ph - gap],
    [sx - pw - sr * 0.6, sy - sr - ph - gap],
  ];
  let best = { px: 4, py: 4 };
  let bestScore = Infinity;
  raw.forEach(([ox, oy], i) => {
    const px = Math.max(4, Math.min(ox, Math.max(4, cw - pw - 4)));
    const py = Math.max(4, Math.min(oy, Math.max(4, ch - ph - 4)));
    let hits = 0;
    for (const c of circles) {
      if (plateHitsCircle(px, py, pw, ph, c)) hits++;
    }
    for (const r of rects) {
      if (plateHitsRect(px, py, pw, ph, r)) hits++;
    }
    const score = hits * 1000 + (Math.abs(px - ox) + Math.abs(py - oy)) * 3 + i;
    if (score < bestScore) {
      bestScore = score;
      best = { px: Math.round(px), py: Math.round(py) };
    }
    if (hits === 0 && px === ox && py === oy) return;
  });
  return best;
}

function drawNamePlate(
  ctx: CanvasRenderingContext2D,
  name: string,
  sub: string,
  sx: number,
  sy: number,
  sr: number,
  nameColor: string,
  circles: ScreenCircle[],
  rects: ScreenRect[],
): ScreenRect {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.font = "700 12.5px 'Noto Sans TC', system-ui, sans-serif";
  const nameW = ctx.measureText(name).width;
  ctx.font = "500 11px 'Noto Sans TC', system-ui, sans-serif";
  const subW = ctx.measureText(sub).width;
  const pw = Math.ceil(Math.max(nameW, subW) + 18);
  const ph = 40;
  const { px, py } = placeNamePlate(
    sx,
    sy,
    sr,
    pw,
    ph,
    ctx.canvas.clientWidth,
    ctx.canvas.clientHeight,
    circles,
    rects,
  );
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, 9);
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(29,36,54,0.28)";
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 2;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = "rgba(180,188,208,0.95)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.font = "700 12.5px 'Noto Sans TC', system-ui, sans-serif";
  ctx.fillStyle = nameColor;
  ctx.fillText(name, px + pw / 2, py + 5);
  ctx.font = "500 11px 'Noto Sans TC', system-ui, sans-serif";
  ctx.fillStyle = "#65676b";
  ctx.fillText(sub, px + pw / 2, py + 21);
  ctx.restore();
  return { x: px, y: py, w: pw, h: ph };
}


// Spatial index for hit-testing: bucket nodes into grid cells once,
// then a pick query only inspects the cells overlapped by the search
// radius instead of scanning every node.
function buildPickGrid<T extends Collidable>(items: T[], cell = 128) {
  const grid = new Map<string, T[]>();
  let maxR = 0;
  for (const it of items) {
    maxR = Math.max(maxR, it.r);
    const key = `${Math.floor(it.x / cell)},${Math.floor(it.y / cell)}`;
    const bucket = grid.get(key) ?? [];
    bucket.push(it);
    grid.set(key, bucket);
  }
  return {
    maxR,
    query(x: number, y: number, radius: number): T[] {
      const out: T[] = [];
      const x0 = Math.floor((x - radius) / cell);
      const x1 = Math.floor((x + radius) / cell);
      const y0 = Math.floor((y - radius) / cell);
      const y1 = Math.floor((y + radius) / cell);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const bucket = grid.get(`${gx},${gy}`);
          if (bucket) out.push(...bucket);
        }
      }
      return out;
    },
  };
}

// Batched crowd rendering: nodes drawn as plain discs are grouped by
// (color, quantized alpha) so a thousand discs cost a handful of fill /
// stroke state changes instead of a thousand save/clip/drawImage cycles.
function drawCrowdDiscs<T extends Collidable & { alpha: number }>(
  ctx: CanvasRenderingContext2D,
  items: T[],
  fillOf: (n: T) => string,
  ringOf: (n: T) => string | null,
  ringWidth: number,
  alphaOf?: (n: T) => number,
): void {
  const aq = (a: number) => Math.round(Math.min(1, Math.max(0, a)) * 12) / 12;
  interface Group {
    color: string;
    alpha: number;
    list: T[];
  }
  const fills = new Map<string, Group>();
  const rings = new Map<string, Group>();
  for (const n of items) {
    const a = aq(alphaOf ? alphaOf(n) : n.alpha);
    const fc = fillOf(n);
    const fk = `${fc}|${a}`;
    let g = fills.get(fk);
    if (!g) {
      g = { color: fc, alpha: a, list: [] };
      fills.set(fk, g);
    }
    g.list.push(n);
    const rc = ringOf(n);
    if (rc) {
      const rk = `${rc}|${a}`;
      let rg = rings.get(rk);
      if (!rg) {
        rg = { color: rc, alpha: a, list: [] };
        rings.set(rk, rg);
      }
      rg.list.push(n);
    }
  }
  for (const g of fills.values()) {
    ctx.save();
    ctx.globalAlpha = g.alpha;
    ctx.fillStyle = g.color;
    ctx.beginPath();
    for (const n of g.list) {
      ctx.moveTo(n.x + n.r, n.y);
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }
  for (const g of rings.values()) {
    ctx.save();
    ctx.globalAlpha = g.alpha;
    ctx.strokeStyle = g.color;
    ctx.lineWidth = ringWidth;
    ctx.beginPath();
    for (const n of g.list) {
      const rr = n.r + ringWidth * 0.4;
      ctx.moveTo(n.x + rr, n.y);
      ctx.arc(n.x, n.y, rr, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();
  }
}

// Grid neighbour lookup for placement checks (spiral pack, new arrivals).
// Largest pairwise overlap (min-distance minus actual distance) among
// items, via the same grid lookup — used to prove a packed layout is
// strictly overlap-free before it becomes a glide target.
function worstOverlap<T extends Collidable>(
  items: T[],
  padding: number,
): number {
  if (items.length < 2) return 0;
  let maxR = 0;
  for (const it of items) maxR = Math.max(maxR, it.r);
  const near = makeGridLookup(items, Math.max(24, maxR * 2 + padding));
  let worst = 0;
  for (const a of items) {
    for (const b of near(a.x, a.y)) {
      if (b === a) continue;
      const overlap =
        a.r + b.r + padding - Math.hypot(b.x - a.x, b.y - a.y);
      if (overlap > worst) worst = overlap;
    }
  }
  return worst;
}

function makeGridLookup<T extends Collidable>(items: T[], cell: number) {
  const grid = new Map<string, T[]>();
  for (const it of items) {
    const key = `${Math.floor(it.x / cell)},${Math.floor(it.y / cell)}`;
    const bucket = grid.get(key) ?? [];
    bucket.push(it);
    grid.set(key, bucket);
  }
  return (x: number, y: number): T[] => {
    const out: T[] = [];
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const bucket = grid.get(`${gx},${gy}`);
        if (bucket) out.push(...bucket);
      }
    }
    return out;
  };
}

/* A circle's own territory on the graph: centre + radius, computed by
   the layout. Discs never overlap — there is always TERRITORY_GAP of
   empty space between two territories and around the owner. */
interface Territory {
  index: number;
  x: number;
  y: number;
  r: number;
}

// Territory-first layout, precomputed once per data change. Every
// 小圈圈 gets its OWN territory: the radius comes from the area its
// members actually need, and the centres are circle-packed around the
// owner (who sits in the middle as an obstacle) so discs never overlap
// and each circle reads as its own island — the old ring layout let big
// circles spill across their neighbours until nothing was separable.
// The world grows to whatever the packing needs; the stage fits it.
// Members phyllotaxis-pack INSIDE their territory and the relaxation
// clamps them to it, so nobody drifts into a neighbour's land; cross-
// circle links still draw over the gaps. Node radius encodes the
// mutual-friend count, so the people who connect the most friends are
// visibly the biggest.
const TERRITORY_GAP = 42;
const OWNER_CLEARANCE = 84;

function layoutCommunities(
  friends: ScoredFriend[],
  edges: Dataset["edges"],
  neighbors: Map<string, Set<string>>,
  communityOf: Map<string, number>,
): {
  nodes: PlacedNode[];
  links: { a: string; b: string; weight: number }[];
  size: number;
  territories: Territory[];
} {
  const names = new Set(friends.map((f) => f.name));
  const links = edges.filter((e) => names.has(e.a) && names.has(e.b));
  // Placement and relaxation run over a name-sorted copy: the incoming
  // array is ranked by this month's score, whose order changes monthly,
  // and iteration order leaking into positions was the other half of
  // the playback reshuffle. Rank is preserved separately for badges.
  const rankOf = new Map(friends.map((f, i) => [f.name, i]));
  const ordered = [...friends].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const mutual = (n: string) => neighbors.get(n)?.size ?? 0;
  const maxMutual = Math.max(1, ...friends.map((f) => mutual(f.name)));
  // Territory size stays mutual-based and stable across months (the
  // map's geography must not swim), while the NODE radius is driven by
  // this period's closeness score — that contrast is what makes month
  // playback readable: hot friends swell, cold friends shrink to dots.
  const stableRadiusOf = (n: string) =>
    9 + Math.sqrt(mutual(n) / maxMutual) * 15;
  const maxScore = Math.max(1, ...friends.map((f) => f.score));
  const radiusOf = (f: ScoredFriend) => {
    const frac = f.score / maxScore;
    return (
      4.5 +
      Math.pow(frac, 0.55) * 17 +
      Math.sqrt(mutual(f.name) / maxMutual) * 3.5
    );
  };
  const alphaOf = (f: ScoredFriend) =>
    f.score <= 0
      ? 0.22
      : 0.45 + 0.55 * Math.sqrt(f.score / maxScore);

  const groups = new Map<number, ScoredFriend[]>();
  for (const f of ordered) {
    const c = communityOf.get(f.name) ?? -1;
    const g = groups.get(c) ?? [];
    g.push(f);
    groups.set(c, g);
  }
  // Packing order uses ONLY dataset-stable keys: the community's size
  // over the WHOLE dataset (not this month's visible subset), then the
  // community index. A circle therefore tends to land in the same spot
  // every month and playback glides stay short.
  const fullSize = new Map<number, number>();
  for (const c of communityOf.values()) {
    fullSize.set(c, (fullSize.get(c) ?? 0) + 1);
  }
  // Territory radius from member area: each member needs a disc of
  // (r + half the node gap); phyllotaxis packing is ~72% dense.
  const territoryRadius = (members: ScoredFriend[]) => {
    let area = 0;
    for (const f of members) {
      const rr = stableRadiusOf(f.name) + 5;
      area += rr * rr;
    }
    return Math.max(58, Math.sqrt(area / 0.72) + 14);
  };
  const groupList = [...groups.entries()]
    .map(([c, members]) => ({ c, members, R: territoryRadius(members) }))
    .sort(
      (a, b) =>
        (fullSize.get(b.c) ?? 0) - (fullSize.get(a.c) ?? 0) || a.c - b.c,
    );

  // Circle-packing around the owner: each territory takes the valid
  // candidate spot closest to the centre — tangent to an already-placed
  // territory or to the owner's clearance disc — so the whole map stays
  // compact without any two territories touching.
  const placed: { x: number; y: number; R: number }[] = [
    { x: 0, y: 0, R: OWNER_CLEARANCE },
  ];
  const centers = new Map<number, { x: number; y: number; R: number }>();
  for (const g of groupList) {
    const R = g.R;
    const candidates: { x: number; y: number; d: number }[] = [];
    const consider = (x: number, y: number) => {
      for (const q of placed) {
        if (Math.hypot(q.x - x, q.y - y) < q.R + R + TERRITORY_GAP - 0.5) {
          return;
        }
      }
      candidates.push({ x, y, d: Math.hypot(x, y) });
    };
    for (const q of placed) {
      const steps = q.R === OWNER_CLEARANCE ? 24 : 12;
      for (let s = 0; s < steps; s++) {
        const ang = -Math.PI / 2 + (s / steps) * Math.PI * 2;
        consider(
          q.x + Math.cos(ang) * (q.R + R + TERRITORY_GAP),
          q.y + Math.sin(ang) * (q.R + R + TERRITORY_GAP),
        );
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    let best = candidates[0] ?? null;
    if (!best) {
      // No tangent spot (shouldn't happen) — spiral out past everything.
      const extent = Math.max(...placed.map((q) => Math.hypot(q.x, q.y) + q.R));
      const ang = -Math.PI / 2 + placed.length * 2.399963;
      best = {
        x: Math.cos(ang) * (extent + R + TERRITORY_GAP),
        y: Math.sin(ang) * (extent + R + TERRITORY_GAP),
        d: extent + R + TERRITORY_GAP,
      };
    }
    const spot: { x: number; y: number; R: number } = { x: best.x, y: best.y, R };
    placed.push(spot);
    centers.set(g.c, spot);
  }
  let extent = OWNER_CLEARANCE + 30;
  for (const g of groupList) {
    const ctr = centers.get(g.c);
    if (ctr) extent = Math.max(extent, Math.hypot(ctr.x, ctr.y) + ctr.R);
  }
  const size = Math.max(720, Math.ceil(extent * 2 + 90));
  const cx = size / 2;
  const cy = size / 2;

  const pos = new Map<string, { x: number; y: number; r: number }>();
  const home = new Map<string, { x: number; y: number }>();
  const circleOf = new Map<string, { x: number; y: number; R: number }>();
  for (const g of groupList) {
    const ctr = centers.get(g.c);
    if (!ctr) continue;
    const hx = cx + ctr.x;
    const hy = cy + ctr.y;
    // Placement order inside a circle uses ONLY stable keys — the
    // dataset-wide mutual count, then the name. The monthly score is
    // deliberately NOT a key: it changes every month, and sorting by it
    // reshuffled the whole spiral on every playback step.
    const sorted = [...g.members].sort(
      (a, b) =>
        mutual(b.name) - mutual(a.name) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    // Incremental spatial grid for this circle's placed members, so
    // spiral spot checks stay O(neighbours) even for huge circles.
    const cell = 64;
    const buckets = new Map<string, { x: number; y: number; r: number }[]>();
    const near = (x: number, y: number) => {
      const out: { x: number; y: number; r: number }[] = [];
      const gx0 = Math.floor(x / cell);
      const gy0 = Math.floor(y / cell);
      for (let gx = gx0 - 1; gx <= gx0 + 1; gx++) {
        for (let gy = gy0 - 1; gy <= gy0 + 1; gy++) {
          const bucket = buckets.get(`${gx},${gy}`);
          if (bucket) out.push(...bucket);
        }
      }
      return out;
    };
    const N = sorted.length;
    sorted.forEach((f, k) => {
      const r = radiusOf(f);
      const rLim = Math.max(0, ctr.R - r - 3);
      // Phyllotaxis scaled to the territory: spot k sits at
      // rLim·√((k+½)/N), so members fill exactly their own disc.
      let spot: { x: number; y: number } | null = null;
      for (let a = 0; a < 2400 && !spot; a++) {
        const kk = k + a;
        const theta = kk * 2.399963;
        const d = Math.min(rLim, rLim * Math.sqrt((kk + 0.5) / (N + 2)));
        const x = hx + Math.cos(theta) * d;
        const y = hy + Math.sin(theta) * d;
        if (near(x, y).every((q) => Math.hypot(q.x - x, q.y - y) >= q.r + r + 9)) {
          spot = { x, y };
        }
      }
      if (!spot) {
        const theta = k * 2.399963;
        spot = {
          x: hx + Math.cos(theta) * rLim,
          y: hy + Math.sin(theta) * rLim,
        };
      }
      // Closeness pull: this period's hot friends sit nearer the
      // circle's centre, inactive ones drift toward the rim. The slot
      // itself is unchanged (stable spiral), only its radius from the
      // centre breathes with the score — movement stays local and the
      // animation glide smooths it.
      const pull = 1.16 - 0.48 * Math.pow(f.score / maxScore, 0.6);
      spot = {
        x: hx + (spot.x - hx) * pull,
        y: hy + (spot.y - hy) * pull,
      };
      pos.set(f.name, { x: spot.x, y: spot.y, r });
      home.set(f.name, spot);
      circleOf.set(f.name, { x: hx, y: hy, R: ctr.R });
      const key = `${Math.floor(spot.x / cell)},${Math.floor(spot.y / cell)}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push({ x: spot.x, y: spot.y, r });
      buckets.set(key, bucket);
    });
  }

  // Relaxation: grid collisions (O(n) per pass) + home pull + territory
  // containment (nobody leaves their circle's land) + owner clearance
  // + world clamp. Pass count scales down at stress sizes.
  const bodies = ordered
    .map((f) => pos.get(f.name))
    .filter((p): p is { x: number; y: number; r: number } => !!p);
  const iters = friends.length > 3000 ? 40 : 90;
  for (let iter = 0; iter < iters; iter++) {
    relaxCollisions(bodies, 10, 1, 0.5);
    for (const f of ordered) {
      const p = pos.get(f.name);
      const h = home.get(f.name);
      const tc = circleOf.get(f.name);
      if (!p || !h) continue;
      p.x += (h.x - p.x) * 0.05;
      p.y += (h.y - p.y) * 0.05;
      if (tc) {
        const dx = p.x - tc.x;
        const dy = p.y - tc.y;
        const d = Math.hypot(dx, dy);
        const maxD = tc.R - p.r + 8;
        if (d > maxD && d > 0.01) {
          p.x = tc.x + (dx / d) * maxD;
          p.y = tc.y + (dy / d) * maxD;
        }
      }
      const d2 = Math.max(1, Math.hypot(p.x - cx, p.y - cy));
      const minCenter = p.r + 46;
      if (d2 < minCenter) {
        p.x = cx + ((p.x - cx) / d2) * minCenter;
        p.y = cy + ((p.y - cy) / d2) * minCenter;
      }
      p.x = Math.min(size - p.r - 6, Math.max(p.r + 6, p.x));
      p.y = Math.min(size - p.r - 6, Math.max(p.r + 6, p.y));
    }
  }
  const nodes: PlacedNode[] = ordered.map((f) => {
    const p = pos.get(f.name) ?? { x: cx, y: cy, r: 12 };
    return {
      name: f.name,
      x: p.x,
      y: p.y,
      r: p.r,
      score: f.score,
      rank: rankOf.get(f.name) ?? 0,
      alpha: alphaOf(f),
    };
  });
  const territories: Territory[] = groupList
    .map((g) => {
      const ctr = centers.get(g.c);
      return ctr
        ? { index: g.c, x: cx + ctr.x, y: cy + ctr.y, r: ctr.R }
        : null;
    })
    .filter((t): t is Territory => t !== null);
  return { nodes, links, size, territories };
}

function drawAvatarNode(
  ctx: CanvasRenderingContext2D,
  name: string,
  x: number,
  y: number,
  r: number,
  ring: string | null,
  ringWidth: number,
  alpha = 1,
  detail = true,
  fill?: string,
) {
  // LOD: nodes that are tiny on screen (the full-view crowd) skip the
  // avatar sprite entirely and draw as a plain colored disc — with 1000
  // nodes on screen this is the difference between smooth and janky.
  // Sprites are only created (and cached) once a node is drawn big.
  if (!detail) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = (fill ?? avatarColor(name));
    ctx.fill();
    ctx.restore();
  } else {
    // A real imported photo wins over the generated initial sprite.
    const img = photoImageOf(name) ?? getAvatarImage(name, fill);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    ctx.restore();
  }
  if (ring) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r + ringWidth * 0.4, 0, Math.PI * 2);
    ctx.strokeStyle = ring;
    ctx.lineWidth = ringWidth;
    ctx.stroke();
    ctx.restore();
  }
}

type AnimNode = PlacedNode & { alpha: number };

/* Animated node transitions: displayed positions / radii / scores / opacity
   ease toward the latest target layout every animation frame, so stepping
   the period — above all month-by-month playback — glides instead of
   jumping. Friends entering the period fade and grow in; friends leaving
   fade and shrink out. A few collision-relaxation passes run per frame so
   nodes keep their padding and never overlap mid-transition either. The
   loop stops by itself once everything has settled. */
function useAnimatedNodes(target: PlacedNode[], padding: number): AnimNode[] {
  const currentRef = useRef<Map<string, AnimNode> | null>(null);
  const targetRef = useRef<PlacedNode[]>(target);
  targetRef.current = target;
  // Name → target lookup built once per target change, not per frame.
  const targetsMapRef = useRef<Map<string, PlacedNode>>(new Map());
  useEffect(() => {
    targetsMapRef.current = new Map(target.map((n) => [n.name, n]));
  }, [target]);
  const rafRef = useRef(0);
  const lastRef = useRef(0);
  const [displayed, setDisplayed] = useState<AnimNode[]>(() =>
    target.map((n) => ({ ...n, alpha: n.alpha ?? 1 })),
  );

  useEffect(() => {
    if (rafRef.current) return;
    lastRef.current = performance.now();
    const tick = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(64, Math.max(1, now - lastRef.current));
      lastRef.current = now;
      if (!currentRef.current) {
        currentRef.current = new Map(
          targetRef.current.map((n) => [
            n.name,
            { ...n, alpha: n.alpha ?? 1 },
          ]),
        );
        setDisplayed([...currentRef.current.values()]);
        return;
      }
      const cur = currentRef.current;
      // τ ≈ 240ms: a slow, critically-damped glide (no velocity, so no
      // overshoot or bounce). Combined with the stable layout and the
      // slower playback tick, month steps read as gentle emphasis
      // changes rather than a reshuffle.
      const k = 1 - Math.exp(-dt / 240);
      const targets = targetsMapRef.current;
      let settled = true;
      for (const t of targets.values()) {
        const c = cur.get(t.name);
        if (!c) {
          // New friend: appear at the target spot, small and transparent.
          cur.set(t.name, { ...t, r: Math.max(2, t.r * 0.35), alpha: 0 });
          settled = false;
          continue;
        }
        c.x += (t.x - c.x) * k;
        c.y += (t.y - c.y) * k;
        c.r += (t.r - c.r) * k;
        c.score += (t.score - c.score) * k;
        c.rank = t.rank;
        c.alpha += ((t.alpha ?? 1) - c.alpha) * k;
        if (
          Math.abs(t.x - c.x) > 0.1 ||
          Math.abs(t.y - c.y) > 0.1 ||
          Math.abs(t.r - c.r) > 0.1 ||
          Math.abs((t.alpha ?? 1) - c.alpha) > 0.01
        ) {
          settled = false;
        }
      }
      const dead: string[] = [];
      for (const [name, c] of cur) {
        if (targets.has(name)) continue;
        c.alpha += (0 - c.alpha) * k;
        c.r += (2 - c.r) * k;
        if (c.alpha < 0.03) dead.push(name);
        else settled = false;
      }
      for (const name of dead) cur.delete(name);
      // Collision relaxation (spatial grid): hold the padding between
      // neighbours while gliding, so nodes never overlap mid-transition.
      const list = [...cur.values()].filter((n) => n.alpha > 0.04);
      relaxCollisions(list, padding, 2, 0.5);
      setDisplayed([...cur.values()]);
      if (!settled) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [target, padding]);

  return displayed;
}

/* ---------------- Bubble physics ---------------- */

interface BubbleBody {
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  score: number;
  rank: number;
  hx: number;
  hy: number;
  tr: number;
  present: boolean;
  phase: number;
}

function makeBubbleBody(n: PlacedNode, settled: boolean): BubbleBody {
  let h = 0;
  for (let i = 0; i < n.name.length; i++) h = (h * 31 + n.name.charCodeAt(i)) | 0;
  return {
    name: n.name,
    x: n.x,
    y: n.y,
    vx: 0,
    vy: 0,
    r: settled ? n.r : Math.max(2, n.r * 0.35),
    alpha: settled ? 1 : 0,
    score: n.score,
    rank: n.rank,
    hx: n.x,
    hy: n.y,
    tr: n.r,
    present: true,
    phase: (Math.abs(h) % 628) / 100,
  };
}

/* Bubbles stay PUT: there is deliberately no pointer physics — hovering
   a bubble only reveals its name label, it never shoves neighbours
   around. The only motion is the month-change glide: positions, radii
   and opacity ease toward the new packed targets with a critically-
   damped exponential (τ ≈ 150ms, no velocity, so nothing can overshoot
   or bounce), and collision passes only nudge gently to absorb the
   small overlaps a radius change creates — the packed targets are
   already overlap-free with their padding. The loop stops by itself
   once everything has settled for ~45 frames. */
function useBubblePhysics(
  target: PlacedNode[],
): { nodes: AnimNode[]; wake: () => void } {
  const bodiesRef = useRef<Map<string, BubbleBody> | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const rafRef = useRef(0);
  const lastRef = useRef(0);
  const calmRef = useRef(0);
  const [displayed, setDisplayed] = useState<AnimNode[]>(() =>
    target.map((n) => ({ ...n, alpha: 1 })),
  );
  // Display objects are persistent and mutated in place each frame —
  // only the containing array is re-created, so a 1000-bubble frame
  // allocates no per-node objects.
  const displayRef = useRef<Map<string, AnimNode>>(new Map());

  const ensureLoop = useCallback(() => {
    if (rafRef.current) return;
    lastRef.current = performance.now();
    calmRef.current = 0;
    const step = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(50, Math.max(1, now - lastRef.current)) / 16.667;
      lastRef.current = now;
      if (!bodiesRef.current) {
        bodiesRef.current = new Map(
          targetRef.current.map((n) => [n.name, makeBubbleBody(n, true)]),
        );
      }
      const bodies = bodiesRef.current;
      let maxOffset = 0;
      let busy = false;
      // The one and only motion: a critically-damped exponential glide
      // toward home / radius / opacity. No velocity is ever accumulated
      // and the pointer is never consulted, so bubbles sit exactly on
      // their packed spots and only move when the month (and therefore
      // the target layout) changes.
      const k = 1 - Math.exp(-(dt * 16.667) / 150);
      for (const b of bodies.values()) {
        const targetR = b.present ? b.tr : 2;
        const targetA = b.present ? 1 : 0;
        b.x += (b.hx - b.x) * k;
        b.y += (b.hy - b.y) * k;
        b.vx = 0;
        b.vy = 0;
        b.r += (targetR - b.r) * k;
        b.alpha += (targetA - b.alpha) * k;
        if (
          Math.abs(targetR - b.r) > 0.15 ||
          Math.abs(targetA - b.alpha) > 0.01 ||
          Math.hypot(b.hx - b.x, b.hy - b.y) > 0.3
        ) {
          busy = true;
        }
        maxOffset = Math.max(maxOffset, Math.hypot(b.hx - b.x, b.hy - b.y));
      }
      // No collision correction in the frame loop: any per-frame push
      // fights the glide (pushed off home → eased back → pushed again)
      // and the pack never comes to rest — that was the visible
      // jitter. Targets are strictly overlap-free by construction, so
      // pure interpolation settles exactly onto them and stops.
      const deadBodies: string[] = [];
      for (const [name, b] of bodies) {
        if (!b.present && b.alpha < 0.03) deadBodies.push(name);
      }
      for (const name of deadBodies) bodies.delete(name);
      const disp = displayRef.current;
      const out: AnimNode[] = [];
      for (const b of bodies.values()) {
        let o = disp.get(b.name);
        if (!o) {
          o = {
            name: b.name,
            x: b.x,
            y: b.y,
            r: b.r,
            score: b.score,
            rank: b.rank,
            alpha: b.alpha,
          };
          disp.set(b.name, o);
        } else {
          o.x = b.x;
          o.y = b.y;
          o.r = b.r;
          o.score = b.score;
          o.rank = b.rank;
          o.alpha = b.alpha;
        }
        out.push(o);
      }
      const deadDisp: string[] = [];
      for (const name of disp.keys()) {
        if (!bodies.has(name)) deadDisp.push(name);
      }
      for (const name of deadDisp) disp.delete(name);
      setDisplayed(out);
      const calm = !busy && maxOffset < 1.2;
      calmRef.current = calm ? calmRef.current + 1 : 0;
      if (calmRef.current < 45) {
        rafRef.current = requestAnimationFrame(step);
      }
    };
    rafRef.current = requestAnimationFrame(step);
  }, []);

  // Sync bodies with the latest packed target, then run the simulation.
  useEffect(() => {
    if (!bodiesRef.current) {
      bodiesRef.current = new Map(
        target.map((n) => [n.name, makeBubbleBody(n, true)]),
      );
    }
    const bodies = bodiesRef.current;
    const seen = new Set<string>();
    for (const t of target) {
      seen.add(t.name);
      const b = bodies.get(t.name);
      if (b) {
        b.hx = t.x;
        b.hy = t.y;
        b.tr = t.r;
        b.score = t.score;
        b.rank = t.rank;
        b.present = true;
      } else {
        bodies.set(t.name, makeBubbleBody(t, false));
      }
    }
    for (const b of bodies.values()) {
      if (!seen.has(b.name)) b.present = false;
    }
    ensureLoop();
  }, [target, ensureLoop]);

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    },
    [],
  );

  return { nodes: displayed, wake: ensureLoop };
}

function GraphCanvas({
  ownerName,
  friends,
  edges,
  neighbors,
  communityOf,
  secondaryOf,
  selected,
  onSelect,
  onAnchor,
  onDismiss,
  playing,
  communityLabelOf,
  sinceIdxOf,
  cursorIdx,
}: {
  ownerName: string;
  friends: ScoredFriend[];
  edges: Dataset["edges"];
  neighbors: Map<string, Set<string>>;
  communityOf: Map<string, number>;
  // Month index when each friendship began (null = unknown); the
  // territory pill counts members who had joined by the cursor month.
  sinceIdxOf: Map<string, number | null>;
  cursorIdx: number;
  // Additional （附加） circles per friend, as community indices —
  // drawn as small color dots under the node.
  secondaryOf: Map<string, number[]>;
  selected: string | null;
  onSelect: (name: string | null) => void;
  // Screen-space anchor (tap point + node radius) for the detail
  // tooltip; null when the tap deselects.
  onAnchor: (a: { x: number; y: number; r: number } | null) => void;
  // Pan / zoom started — the detail tooltip dismisses.
  onDismiss: () => void;
  // During month playback the draw switches to a cheaper mode (fewer
  // links, no badges/dots) so 1000 nodes stay fluid. The canvas itself
  // always renders at full display DPR so labels stay sharp.
  playing: boolean;
  communityLabelOf: (c: number) => string;
}) {
  const {
    nodes: targetNodes,
    links,
    size: layoutSize,
    territories,
  } = useMemo(
    () => layoutCommunities(friends, edges, neighbors, communityOf),
    [friends, edges, neighbors, communityOf],
  );
  const center = layoutSize / 2;
  const isCrowd = friends.length > 300;
  // Displayed nodes glide toward the target layout (smooth playback).
  const nodes = useAnimatedNodes(targetNodes, 8);
  const [hovered, setHovered] = useState<string | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const [hoveredCircle, setHoveredCircle] = useState<number | null>(null);
  const hoveredCircleRef = useRef<number | null>(null);
  const maxScore = useMemo(
    () => Math.max(1, ...friends.map((f) => f.score)),
    [friends],
  );
  const maxWeight = useMemo(
    () => Math.max(1, ...links.map((l) => l.weight)),
    [links],
  );
  // Members who had already become friends by the cursor month, per
  // circle — the pill's headcount accumulates as the timeline advances
  // (a circle's later joiners are not counted early). Friends whose
  // start is unknown count as joined.
  const joinedCounts = useMemo(() => {
    const m = new Map<number, number>();
    for (const f of friends) {
      const s = sinceIdxOf.get(f.name);
      if (s != null && s > cursorIdx) continue;
      const c = communityOf.get(f.name) ?? -1;
      m.set(c, (m.get(c) ?? 0) + 1);
    }
    return m;
  }, [friends, communityOf, sinceIdxOf, cursorIdx]);
  // Per-link render data (color components, width, strength fraction)
  // is computed once per link set — the per-frame draw only batches
  // strokes by style instead of re-parsing colors per link per frame.
  const linkRender = useMemo(
    () =>
      links.map((l) => {
        const ca = communityOf.get(l.a) ?? -1;
        const sameCircle = ca === (communityOf.get(l.b) ?? -2);
        const hex = sameCircle ? communityColor(ca) : "#65676b";
        const wFrac = l.weight / maxWeight;
        return {
          a: l.a,
          b: l.b,
          sameCircle,
          r: parseInt(hex.slice(1, 3), 16),
          g: parseInt(hex.slice(3, 5), 16),
          bl: parseInt(hex.slice(5, 7), 16),
          wFrac,
          width: isCrowd ? 1 + wFrac * 2 : 1 + wFrac * 3.5,
        };
      }),
    [links, communityOf, maxWeight, isCrowd],
  );
  // Playback draws only the strongest links — the full web returns
  // when playback stops.
  const playLinks = useMemo(
    () => [...linkRender].sort((x, y) => y.wFrac - x.wFrac).slice(0, 800),
    [linkRender],
  );
  const byName = useMemo(() => new Map(nodes.map((n) => [n.name, n])), [nodes]);
  const selNeighbors = selected ? (neighbors.get(selected) ?? new Set<string>()) : null;
  const selCommunity = selected ? (communityOf.get(selected) ?? -1) : null;

  // Circle hit-testing for hover highlighting uses the layout
  // territories, so it matches the discs on screen exactly. (There is
  // deliberately NO drag-to-recircle on the graph — dragging only pans;
  // re-circling lives on the 小圈圈 page where it can't fight the map.)
  const regionsRef = useRef<
    { index: number; x: number; y: number; r: number }[]
  >(territories);
  regionsRef.current = territories;
  const regionAt = useCallback((x: number, y: number): number | null => {
    let best: { index: number; r: number } | null = null;
    for (const region of regionsRef.current) {
      if (Math.hypot(region.x - x, region.y - y) <= region.r) {
        if (!best || region.r < best.r) best = region;
      }
    }
    return best?.index ?? null;
  }, []);

  // Dim factor per node when someone is selected: the selected friend and
  // their mutual friends stay bright, everyone else fades back.
  const dimOf = useCallback(
    (name: string): number => {
      if (!selected) return 1;
      if (name === selected) return 1;
      return selNeighbors?.has(name) ? 0.95 : 0.16;
    },
    [selected, selNeighbors],
  );

  const lastTRef = useRef<Transform>({ scale: 1, tx: 0, ty: 0 });
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, t: Transform) => {
      lastTRef.current = t;
      const dpr =
        ctx.canvas.clientWidth > 0
          ? ctx.canvas.width / ctx.canvas.clientWidth
          : 1;
      ctx.setTransform(dpr * t.scale, 0, 0, dpr * t.scale, dpr * t.tx, dpr * t.ty);
      // Viewport culling: at tens of thousands of nodes, only what the
      // visible rectangle can show is ever drawn.
      const rect = visibleWorldRect(ctx, t);
      // Territory backdrops: each 小圈圈 owns a non-overlapping tinted
      // disc from the layout — its own island of space. The selected
      // friend's circle and the hovered circle glow stronger.
      for (const ter of territories) {
        if (!inRect(ter.x, ter.y, ter.r, rect)) continue;
        const c = ter.index;
        const isSelCluster = selCommunity !== null && c === selCommunity;
        const isHovCluster = hoveredCircle === c;
        const base =
          selCommunity !== null
            ? isSelCluster
              ? 0.15
              : 0.03
            : isHovCluster
              ? 0.16
              : 0.09;
        ctx.beginPath();
        ctx.arc(ter.x, ter.y, ter.r, 0, Math.PI * 2);
        ctx.fillStyle = communityColor(c);
        ctx.globalAlpha = base;
        ctx.fill();
        ctx.globalAlpha = 1;
        if (isHovCluster || isSelCluster) {
          ctx.beginPath();
          ctx.arc(ter.x, ter.y, ter.r, 0, Math.PI * 2);
          ctx.strokeStyle = communityColor(c);
          ctx.globalAlpha = 0.45;
          ctx.lineWidth = 1.5 / t.scale;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      // Owner links (subtle — the friend network is the main story).
      // In a crowd only the strongest ~150 get an owner link; the rest
      // would just be noise (nodes and friend links are all still drawn).
      friends.forEach((f, fi) => {
        const n = byName.get(f.name);
        if (!n) return;
        if (!inRect(n.x, n.y, n.r, rect)) return;
        const isSel = selected === f.name;
        if (isCrowd && !isSel && fi >= (playing ? 40 : 150)) return;
        ctx.beginPath();
        ctx.moveTo(center, center);
        ctx.lineTo(n.x, n.y);
        ctx.strokeStyle = isSel
          ? `rgba(24,119,242,${n.alpha})`
          : `rgba(102,112,140,${(0.08 + (f.score / maxScore) * 0.22) * n.alpha * dimOf(f.name)})`;
        ctx.lineWidth = 1 + (f.score / maxScore) * 3;
        ctx.stroke();
      });
      // Friend-friend links: thickness = link strength; same-circle
      // links take the circle's color, cross-circle links stay gray.
      // Selecting a friend lights up their mutual-friend web. Strokes
      // are batched: links sharing a (quantized) style go into one
      // Path2D and a single stroke call.
      {
        const linkList = playing ? playLinks : linkRender;
        const batches = new Map<
          string,
          { path: Path2D; style: string; width: number }
        >();
        for (const l of linkList) {
          const a = byName.get(l.a);
          const b = byName.get(l.b);
          if (!a || !b) continue;
          if (!inRect(a.x, a.y, a.r, rect) && !inRect(b.x, b.y, b.r, rect)) {
            continue;
          }
          const fade = Math.min(a.alpha, b.alpha);
          if (fade < 0.02) continue;
          const fq = Math.round(fade * 12) / 12;
          let style: string;
          if (selected) {
            const touches = l.a === selected || l.b === selected;
            const bothMutual =
              selNeighbors?.has(l.a) && selNeighbors?.has(l.b);
            if (touches) style = `rgba(24,119,242,${0.75 * fq})`;
            else if (bothMutual) style = `rgba(102,112,140,${0.45 * fq})`;
            else style = `rgba(102,112,140,${0.05 * fq})`;
          } else if (l.sameCircle) {
            style = `rgba(${l.r},${l.g},${l.bl},${(0.2 + l.wFrac * 0.4) * fq * (isCrowd ? 0.6 : 1)})`;
          } else {
            style = `rgba(102,112,140,${(0.1 + l.wFrac * 0.15) * fq * (isCrowd ? 0.6 : 1)})`;
          }
          const key = `${style}|${l.width.toFixed(2)}`;
          let batch = batches.get(key);
          if (!batch) {
            batch = { path: new Path2D(), style, width: l.width };
            batches.set(key, batch);
          }
          batch.path.moveTo(a.x, a.y);
          batch.path.lineTo(b.x, b.y);
        }
        for (const batch of batches.values()) {
          ctx.strokeStyle = batch.style;
          ctx.lineWidth = batch.width;
          ctx.stroke(batch.path);
        }
      }
      // Owner avatar at the center.
      ctx.beginPath();
      ctx.arc(center, center, 30, 0, Math.PI * 2);
      ctx.fillStyle = "#1877f2";
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 16px 'Noto Sans TC', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(initialOf(ownerName), center, center + 1);
      // Friend avatars: ring in the circle's color, accent when selected.
      // LOD: nodes under ~10px on screen are batched plain discs (one
      // fill per color); the avatar sprite appears once a node is big
      // (or hovered/selected). Off-viewport nodes are culled entirely.
      const crowdNodes: AnimNode[] = [];
      for (const n of nodes) {
        if (!inRect(n.x, n.y, n.r + 4, rect)) continue;
        const isSel = selected === n.name;
        const isHov = hovered === n.name;
        const alpha = n.alpha * dimOf(n.name);
        if (isSel || isHov || n.r * t.scale >= 10) {
          drawAvatarNode(
            ctx,
            n.name,
            n.x,
            n.y,
            n.r,
            isSel || isHov
              ? "#1877f2"
              : communityColor(communityOf.get(n.name) ?? -1),
            isSel ? 3.5 : 2.5,
            alpha,
            true,
            // Body color = the node's PRIMARY circle color, always —
            // never the per-name hash color (a blue body inside the
            // pink territory reads as a bug). Secondary circles are
            // shown only as the small dots below, never as body color.
            communityColor(communityOf.get(n.name) ?? -1),
          );
        } else {
          crowdNodes.push(n);
        }
      }
      drawCrowdDiscs(
        ctx,
        crowdNodes,
        (n) => communityColor(communityOf.get(n.name) ?? -1),
        (n) => communityColor(communityOf.get(n.name) ?? -1),
        2.5,
        (n) => n.alpha * dimOf(n.name),
      );
      // Screen-space overlays: territory name pills, mutual-friend
      // count badges, secondary-circle dots, and full names ONLY for
      // the hovered / selected node (avatars carry the rest).
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const pills: {
        x: number;
        y: number;
        w: number;
        label: string;
        color: string;
        active: boolean;
      }[] = [];
      ctx.font = "700 12px 'Noto Sans TC', system-ui, sans-serif";
      for (const ter of territories) {
        if (!inRect(ter.x, ter.y, ter.r, rect)) continue;
        const sr = ter.r * t.scale;
        const active =
          selCommunity === ter.index || hoveredCircle === ter.index;
        if (sr < 42 && !active) continue;
        const joined = joinedCounts.get(ter.index) ?? 0;
        const label = `${communityLabelOf(ter.index)} · ${joined} 人`;
        const w = ctx.measureText(label).width + 16;
        pills.push({
          x: ter.x * t.scale + t.tx - w / 2,
          y: (ter.y - ter.r) * t.scale + t.ty + 8,
          w,
          label,
          color: communityColor(ter.index),
          active,
        });
      }
      // Nudge overlapping pills so neighboring circles don't stack their
      // names on a phone-width canvas.
      const gap = 4;
      const h = 20;
      for (let pass = 0; pass < 8; pass++) {
        let moved = false;
        for (let i = 0; i < pills.length; i++) {
          for (let j = i + 1; j < pills.length; j++) {
            const a = pills[i];
            const b = pills[j];
            if (
              a.x + a.w + gap <= b.x ||
              b.x + b.w + gap <= a.x ||
              a.y + h + gap <= b.y ||
              b.y + h + gap <= a.y
            ) {
              continue;
            }
            const lower = a.y > b.y || (a.y === b.y && a.x > b.x) ? a : b;
            const upper = lower === a ? b : a;
            lower.y = upper.y + h + gap;
            moved = true;
          }
        }
        if (!moved) break;
      }
      for (const pill of pills) {
        ctx.save();
        ctx.font = "700 12px 'Noto Sans TC', system-ui, sans-serif";
        ctx.beginPath();
        ctx.roundRect(pill.x, pill.y, pill.w, h, 10);
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.fill();
        ctx.strokeStyle = pill.color;
        ctx.globalAlpha = pill.active ? 0.9 : 0.55;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#050505";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pill.label, pill.x + pill.w / 2, pill.y + h / 2 + 0.5);
        ctx.restore();
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const labelNodes: {
        name: string;
        sx: number;
        sy: number;
        sr: number;
        count: number;
        isSel: boolean;
      }[] = [];
      const badges: ScreenCircle[] = [];
      for (const n of nodes) {
        if (!inRect(n.x, n.y, n.r + 4, rect)) continue;
        const isSel = selected === n.name;
        const isHov = hovered === n.name;
        const sr = n.r * t.scale;
        const sx = n.x * t.scale + t.tx;
        const sy = n.y * t.scale + t.ty;
        const count = neighbors.get(n.name)?.size ?? 0;
        const alpha = n.alpha * dimOf(n.name);
        if (!playing && count > 0 && sr >= 14 && (!isCrowd || n.rank < 200)) {
          const bx = sx + sr * 0.74;
          const by = sy - sr * 0.74;
          badges.push({ x: bx, y: by, r: 12 });
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(bx, by, 8.5, 0, Math.PI * 2);
          ctx.fillStyle = communityColor(communityOf.get(n.name) ?? -1);
          ctx.fill();
          ctx.fillStyle = AVATAR_TEXT;
          ctx.font = "700 10px 'Noto Sans TC', system-ui, sans-serif";
          ctx.textBaseline = "middle";
          ctx.fillText(count > 99 ? "99+" : String(count), bx, by + 0.5);
          ctx.restore();
          ctx.textBaseline = "top";
        }
        // Additional-circle dots: one small dot per 附加圈子， in that
        // circle's color, along the node's lower edge.
        const secs = secondaryOf.get(n.name);
        if (!playing && secs && secs.length > 0 && sr >= 12) {
          const shown = secs.slice(0, 4);
          shown.forEach((sc, i) => {
            const dx = sx + (i - (shown.length - 1) / 2) * 11;
            const dy = sy + sr * 0.82;
            badges.push({ x: dx, y: dy, r: 7 });
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(dx, dy, 4, 0, Math.PI * 2);
            ctx.fillStyle = communityColor(sc);
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = "#ffffff";
            ctx.stroke();
            ctx.restore();
          });
        }
        if (isSel || isHov) {
          labelNodes.push({ name: n.name, sx, sy, sr, count, isSel });
        }
      }
      if (labelNodes.length > 0) {
        const circles: ScreenCircle[] = [];
        for (const n of nodes) {
          if (!inRect(n.x, n.y, n.r + 4, rect)) continue;
          circles.push({
            x: n.x * t.scale + t.tx,
            y: n.y * t.scale + t.ty,
            r: n.r * t.scale + 3,
          });
        }
        const taken: ScreenRect[] = pills.map((pill) => ({
          x: pill.x,
          y: pill.y,
          w: pill.w,
          h,
        }));
        for (const item of labelNodes) {
          const blocked = circles.filter(
            (c) => Math.hypot(c.x - item.sx, c.y - item.sy) > 1,
          );
          blocked.push(...badges);
          const plate = drawNamePlate(
            ctx,
            item.name,
            `共同朋友 ${item.count} 位`,
            item.sx,
            item.sy,
            item.sr,
            item.isSel ? "#1877f2" : "#050505",
            blocked,
            taken,
          );
          taken.push(plate);
        }
      }
    },
    [
      friends,
      links,
      linkRender,
      playLinks,
      playing,
      joinedCounts,

      nodes,
      byName,
      maxScore,
      maxWeight,
      selected,
      hovered,
      ownerName,
      neighbors,
      communityOf,
      selNeighbors,
      selCommunity,
      dimOf,
      center,
      isCrowd,
      communityLabelOf,
      territories,
      hoveredCircle,
      secondaryOf,
    ],
  );

  const pickGrid = useMemo(() => buildPickGrid(nodes), [nodes]);
  const pick = useCallback(
    (wx: number, wy: number): AnimNode | null => {
      let best: AnimNode | null = null;
      let bestD = Infinity;
      for (const n of pickGrid.query(wx, wy, pickGrid.maxR + 6)) {
        const d = Math.hypot(n.x - wx, n.y - wy);
        if (d <= n.r + 6 && d < bestD) {
          best = n;
          bestD = d;
        }
      }
      return best;
    },
    [pickGrid],
  );

  const onTap = useCallback(
    (wx: number, wy: number, sx: number, sy: number) => {
      const best = pick(wx, wy);
      const selecting = best !== null && selected !== best.name;
      onAnchor(
        selecting && best
          ? { x: sx, y: sy, r: best.r * lastTRef.current.scale }
          : null,
      );
      onSelect(best ? (selected === best.name ? null : best.name) : null);
    },
    [pick, selected, onSelect, onAnchor],
  );

  const onHover = useCallback(
    (wx: number, wy: number) => {
      const best = pick(wx, wy);
      const name = best?.name ?? null;
      if (hoveredRef.current !== name) {
        hoveredRef.current = name;
        setHovered(name);
      }
      // Hovering a circle's empty land highlights that circle (and its
      // name pill) without touching any node.
      const circle = name === null ? regionAt(wx, wy) : null;
      if (hoveredCircleRef.current !== circle) {
        hoveredCircleRef.current = circle;
        setHoveredCircle(circle);
      }
      return name !== null;
    },
    [pick, regionAt],
  );

  const onHoverEnd = useCallback(() => {
    hoveredRef.current = null;
    setHovered(null);
    hoveredCircleRef.current = null;
    setHoveredCircle(null);
  }, []);

  return (
    <CanvasStage
      bounds={{ minX: 0, minY: 0, maxX: layoutSize, maxY: layoutSize }}
      draw={draw}
      onTap={onTap}
      onHover={onHover}
      onHoverEnd={onHoverEnd}
      onGestureStart={onDismiss}
      ariaLabel="朋友小圈圈關係圖（可拖移縮放，點頭像看明細）"
    />
  );
}

/* ---------------- Bubble chart (Canvas) ---------------- */

// Deterministic centre-out packing: the layout is a pure function of
// THIS month's scores — never of last month's positions (the earlier
// keep-your-spot scheme stranded grown bubbles at the rim and left
// voids where shrunk bubbles used to sit). Friends sort by radius,
// largest first, and seed onto a phyllotaxis spiral whose distance
// grows with cumulative area: the closest friend sits at the centre
// and closeness falls off outward. A relaxation (home pull toward the
// spiral seed + collision separation) then makes the pack tight and
// strictly overlap-free. Month changes interpolate smoothly between
// two such packs and then rest exactly on the target — no continuous
// simulation, no jitter.
function packBubbles(
  friends: ScoredFriend[],
): { placed: PlacedNode[]; bounds: number } {
  const maxScore = Math.max(1, ...friends.map((f) => f.score));
  const PAD = 8;
  // Radius mapping: strongly non-linear (power 1.8) so score gaps
  // read clearly in size — e.g. 702 vs 905 分 → radius ≈60 vs ≈89 —
  // while packing still guarantees the padding between bubbles.
  const radiusOf = (f: ScoredFriend) =>
    9 + Math.pow(f.score / maxScore, 1.8) * 80;
  const sorted = [...friends].sort(
    (a, b) =>
      radiusOf(b) - radiusOf(a) ||
      b.score - a.score ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  const pos = new Map<string, { x: number; y: number; r: number }>();
  let cumArea = 0;
  sorted.forEach((f, i) => {
    const r = radiusOf(f);
    cumArea += Math.PI * Math.pow(r + PAD, 2);
    const dist = i === 0 ? 0 : Math.sqrt(cumArea / Math.PI) * 0.94;
    const theta = i * 2.399963;
    pos.set(f.name, {
      x: Math.cos(theta) * dist,
      y: Math.sin(theta) * dist,
      r,
    });
  });
  // Relaxation: home pull toward the spiral seed, then grid collision
  // separation — the seed is already near-feasible, so this converges
  // to a tight pack that keeps the centre-out order. Grid passes keep
  // it O(n) per iteration even at 1000 bubbles.
  const home = new Map(
    [...pos.entries()].map(([n, p]) => [n, { x: p.x, y: p.y }]),
  );
  const bodies = [...pos.values()];
  const names = sorted.map((f) => f.name);
  const iters = friends.length > 3000 ? 40 : 80;
  for (let iter = 0; iter < iters; iter++) {
    for (const name of names) {
      const p = pos.get(name);
      const h = home.get(name);
      if (!p || !h) continue;
      p.x += (h.x - p.x) * 0.08;
      p.y += (h.y - p.y) * 0.08;
    }
    relaxCollisions(bodies, PAD, 1, 0.5);
  }
  // Hard separation until strictly overlap-free (bounded): the resting
  // layout the glide settles onto must have zero residual overlap, or
  // the display would never come fully to rest.
  for (let pass = 0; pass < 40; pass++) {
    relaxCollisions(bodies, PAD, 1, 0.5);
    if (worstOverlap(bodies, PAD) <= 0.5) break;
  }
  // Recentre on the final centroid so the pack stays centred in its
  // bounds as it breathes between months.
  if (bodies.length > 0) {
    let fx = 0;
    let fy = 0;
    for (const p of bodies) {
      fx += p.x;
      fy += p.y;
    }
    fx /= bodies.length;
    fy /= bodies.length;
    for (const p of bodies) {
      p.x -= fx;
      p.y -= fy;
    }
  }
  const placed: PlacedNode[] = friends.map((f, i) => {
    const p = pos.get(f.name) ?? { x: 0, y: 0, r: radiusOf(f) };
    return { name: f.name, x: p.x, y: p.y, r: p.r, score: f.score, rank: i };
  });
  const bounds = Math.max(60, ...placed.map((q) => Math.hypot(q.x, q.y) + q.r));
  return { placed, bounds };
}

function BubbleCanvas({
  friends,
  selected,
  onSelect,
  onAnchor,
  onDismiss,
  playing: _playing,
  communityOf,
}: {
  friends: ScoredFriend[];
  selected: string | null;
  onSelect: (name: string | null) => void;
  onAnchor: (a: { x: number; y: number; r: number } | null) => void;
  onDismiss: () => void;
  playing: boolean;
  // Bubbles wear their circle's color — the same pastel the
  // relationship graph uses for that circle, across both views.
  communityOf: Map<string, number>;
}) {
  // The pack is a deterministic function of this month's scores (see
  // packBubbles); the display glides between successive packs.
  const { placed: targetPlaced, bounds: targetBounds } = useMemo(
    () => packBubbles(friends),
    [friends],
  );
  // Bubbles sit exactly on the packed layout's spots; the only motion
  // is the smooth month-change glide (see useBubblePhysics). Hovering
  // never moves a bubble — it only reveals the name label.
  const { nodes: placed } = useBubblePhysics(targetPlaced);
  const placedRef = useRef(placed);
  placedRef.current = placed;
  const [hovered, setHovered] = useState<string | null>(null);
  const hoveredRef = useRef<string | null>(null);
  // Hysteresis on the fit bounds: only refit when the extent changes
  // materially, so month-by-month playback doesn't keep resetting the
  // view (and the user's zoom) every step.
  const [bounds, setBounds] = useState(targetBounds);
  useEffect(() => {
    setBounds((b) =>
      targetBounds > b * 1.08 || targetBounds < b * 0.7 ? targetBounds : b,
    );
  }, [targetBounds]);

  const lastTRef = useRef<Transform>({ scale: 1, tx: 0, ty: 0 });
  const draw = useCallback(
    (ctx: CanvasRenderingContext2D, t: Transform) => {
      lastTRef.current = t;
      const dpr =
        ctx.canvas.clientWidth > 0
          ? ctx.canvas.width / ctx.canvas.clientWidth
          : 1;
      ctx.setTransform(dpr * t.scale, 0, 0, dpr * t.scale, dpr * t.tx, dpr * t.ty);
      // Viewport culling + batched crowd discs (see GraphCanvas).
      const rect = visibleWorldRect(ctx, t);
      const crowdNodes: AnimNode[] = [];
      for (const n of placed) {
        if (!inRect(n.x, n.y, n.r + 4, rect)) continue;
        const isSel = selected === n.name;
        const isHov = hovered === n.name;
        // LOD: full-view crowd bubbles are plain discs; the avatar
        // sprite appears once a bubble is ~9px+ on screen (or active).
        if (isSel || isHov || n.r * t.scale >= 9) {
          drawAvatarNode(
            ctx,
            n.name,
            n.x,
            n.y,
            n.r,
            isSel || isHov ? "#1877f2" : n.rank < 3 ? "#0866ff" : null,
            isSel ? 4 : 3,
            n.alpha,
            true,
            communityColor(communityOf.get(n.name) ?? -1),
          );
        } else {
          crowdNodes.push(n);
        }
      }
      drawCrowdDiscs(
        ctx,
        crowdNodes,
        (n) => communityColor(communityOf.get(n.name) ?? -1),
        (n) => (n.rank < 3 ? "#0866ff" : null),
        3,
      );
      // Full names appear ONLY for the hovered / selected bubble — the
      // rest show just the avatar (initial), keeping the chart clean.
      // Drawn last, and shifted off neighbouring bubbles so the plate
      // is neither covered nor covering a neighbour.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const bubbleLabels = placed.filter(
        (n) => selected === n.name || hovered === n.name,
      );
      if (bubbleLabels.length > 0) {
        const circles: ScreenCircle[] = placed.map((n) => ({
          x: n.x * t.scale + t.tx,
          y: n.y * t.scale + t.ty,
          r: n.r * t.scale + 3,
        }));
        const taken: ScreenRect[] = [];
        for (const n of bubbleLabels) {
          const sx = n.x * t.scale + t.tx;
          const sy = n.y * t.scale + t.ty;
          const blocked = circles.filter(
            (c) => Math.hypot(c.x - sx, c.y - sy) > 1,
          );
          const plate = drawNamePlate(
            ctx,
            n.name,
            `${Math.round(n.score).toLocaleString()} 分`,
            sx,
            sy,
            n.r * t.scale,
            selected === n.name ? "#1877f2" : "#050505",
            blocked,
            taken,
          );
          taken.push(plate);
        }
      }
    },
    [placed, selected, hovered, communityOf],
  );

  const pickGrid = useMemo(() => buildPickGrid(placed), [placed]);
  const pick = useCallback(
    (wx: number, wy: number): AnimNode | null => {
      let best: AnimNode | null = null;
      let bestD = Infinity;
      for (const n of pickGrid.query(wx, wy, pickGrid.maxR + 4)) {
        const d = Math.hypot(n.x - wx, n.y - wy);
        if (d <= n.r + 4 && d < bestD) {
          best = n;
          bestD = d;
        }
      }
      return best;
    },
    [pickGrid],
  );

  const onTap = useCallback(
    (wx: number, wy: number, sx: number, sy: number) => {
      const best = pick(wx, wy);
      const selecting = best !== null && selected !== best.name;
      onAnchor(
        selecting && best
          ? { x: sx, y: sy, r: best.r * lastTRef.current.scale }
          : null,
      );
      onSelect(best ? (selected === best.name ? null : best.name) : null);
    },
    [pick, selected, onSelect, onAnchor],
  );

  const onHover = useCallback(
    (wx: number, wy: number) => {
      // Hover ONLY picks the bubble under the pointer so its full name
      // shows — positions are never affected. Hysteresis keeps the
      // tooltip stable: the current bubble stays hovered while the
      // pointer is anywhere inside it (+2 margin), and a neighbour
      // takes over only once the pointer is well inside it (within
      // 70% of its radius) — crossing rim/gap zones no longer flips
      // the tooltip between adjacent bubbles every few pixels.
      const cur = hoveredRef.current;
      const nodes = placedRef.current;
      const curNode = cur ? nodes.find((n) => n.name === cur) : undefined;
      if (
        curNode &&
        Math.hypot(wx - curNode.x, wy - curNode.y) <= curNode.r + 2
      ) {
        return true;
      }
      const best = pick(wx, wy);
      if (best && curNode && best.name !== cur) {
        const bn = nodes.find((n) => n.name === best.name);
        if (bn && Math.hypot(wx - bn.x, wy - bn.y) > bn.r * 0.7) {
          return true; // rim zone: keep the previous hover
        }
      }
      const name = best?.name ?? null;
      if (hoveredRef.current !== name) {
        hoveredRef.current = name;
        setHovered(name);
      }
      return name !== null;
    },
    [pick],
  );

  const onHoverEnd = useCallback(() => {
    hoveredRef.current = null;
    setHovered(null);
  }, []);

  return (
    <CanvasStage
      bounds={{ minX: -bounds, minY: -bounds, maxX: bounds, maxY: bounds }}
      draw={draw}
      onTap={onTap}
      onHover={onHover}
      onHoverEnd={onHoverEnd}
      ariaLabel="親近好友泡泡圖（泡泡越大越親近，可拖移縮放）"
      onGestureStart={onDismiss}
    />
  );
}

function EmptyViz() {
  return (
    <EmptyState
      title="暫無資料"
      hint="選取的期間內沒有互動紀錄，換一段時間試試。"
    />
  );
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path
        d="M2 2 L10 10 M10 2 L2 10"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

// Shared empty-state block: same card language as list rows / details.
function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="anim-fade absolute inset-0 flex items-center justify-center overflow-y-auto bg-white p-4">
      <div className="panel flex w-full max-w-sm flex-col items-center bg-[var(--surface)] px-6 py-8 text-center">
        <span
          aria-hidden
          className="flex h-12 w-12 items-center justify-center rounded-md border border-[var(--border)] bg-white text-[var(--dim)]"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
            <circle cx="9" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="16.5" cy="10.5" r="2.4" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M3.5 19c.8-3 3-4.6 5.5-4.6s4.7 1.6 5.5 4.6M14.5 15.2c.6-.3 1.3-.5 2-.5 2 0 3.6 1.3 4.2 3.8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <p className="mt-3 font-display text-lg font-bold">{title}</p>
        {hint && (
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{hint}</p>
        )}
        {action && <div className="mt-4">{action}</div>}
      </div>
    </div>
  );
}

function NoDataState({
  onImport,
  onQuick,
}: {
  onImport: () => void;
  onQuick: () => void;
}) {
  return (
    <EmptyState
      title="暫無資料"
      hint={
        <>
          不必先等官方匯出。打開「快速匯入」，把提示詞交給 Muse，再選它下載的 ZIP。完整歷史到了，再用「匯入封存」覆蓋。
        </>
      }
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className="btn-primary px-5 py-2 text-sm" onClick={onQuick}>
            快速匯入
          </button>
          <button type="button" className="btn-ghost px-5 py-2 text-sm" onClick={onImport}>
            匯入封存
          </button>
        </div>
      }
    />
  );
}

/* ---------------- Ranking ---------------- */

// Merged friends tab: one list surface with three sort modes —
// 親密度排行 / 共同朋友 / 重要但被忽略 (the former standalone neglected
// view) — sharing one search box.
function FriendsView({
  scored,
  rawFriends,
  weights,
  cursorIdx,
  minIdx,
  neighbors,
  communityOf,
  selected,
  onSelect,
  renderDetail,
}: {
  scored: ScoredFriend[];
  rawFriends: Dataset["friends"];
  weights: Weights;
  cursorIdx: number;
  minIdx: number | null;
  neighbors: Map<string, Set<string>>;
  communityOf: Map<string, number>;
  selected: string | null;
  onSelect: (name: string | null) => void;
  renderDetail: (name: string) => ReactNode;
}) {
  const [mode, setMode] = useState<"score" | "mutual" | "neglected">("score");
  const [query, setQuery] = useState("");
  const [neglectFilter, setNeglectFilter] = useState<NeglectFilter>("all");
  return (
    <div className="absolute inset-0 flex flex-col bg-white">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 px-3 pt-4 pb-3 sm:px-4">
        {/* One single pill group: the three sort modes followed by the
            three neglect filters, all in one row/group (wrapping as a
            whole on narrow screens — never a horizontal scrollbar). The
            filters are always visible: tapping one switches to the
            neglected mode with that filter applied. There is no
            separate 全部 button — the 重要但被忽略 mode with no filter
            selected IS the full list. */}
        <div
          className="seg w-full min-w-0 flex-wrap rounded-md"
          role="tablist"
          aria-label="好友排序模式與被忽略篩選"
        >
          {(
            [
              ["score", "親密度排行"],
              ["mutual", "共同朋友"],
              ["neglected", "重要但被忽略"],
            ] as const
          ).map(([key, label]) => {
            // Exactly ONE of the six buttons is active at a time:
            // 「重要但被忽略」 lights only when it means "show all" (no
            // specific filter); once a filter is picked, only that
            // filter lights.
            const isActive =
              key === "neglected"
                ? mode === "neglected" && neglectFilter === "all"
                : mode === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={isActive}
                className="seg-btn px-3 py-1 text-sm"
                onClick={() => {
                  setMode(key);
                  // 「重要但被忽略」 itself means "show all": entering the
                  // mode clears any specific neglect filter.
                  if (key === "neglected") setNeglectFilter("all");
                }}
              >
                {label}
              </button>
            );
          })}
          <span aria-hidden className="mx-1 hidden w-px self-stretch bg-[var(--border)] sm:block" />
          {(
            [
              ["peak", "曾經熱絡"],
              ["mutual", "共同朋友多"],
              ["initiative", "對方主動"],
            ] as [NeglectFilter, string][]
          ).map(([key, label]) => {
            const active = mode === "neglected" && neglectFilter === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                className="seg-btn px-2.5 py-1 text-sm"
                onClick={() => {
                  setMode("neglected");
                  setNeglectFilter(active ? "all" : key);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        <div className="relative">
          <svg
            aria-hidden
            width="14"
            height="14"
            viewBox="0 0 16 16"
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--dim)]"
          >
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.6" fill="none" />
            <path d="M10.6 10.6 L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋朋友"
            aria-label="搜尋朋友"
            className="w-full rounded-md border border-[var(--border)] bg-white py-1.5 pl-9 pr-4 text-sm outline-none placeholder:text-[var(--dim)]/70"
          />
        </div>
      </div>
      <div className="relative min-h-0 flex-1 border-t border-[var(--border)]">
        {mode === "neglected" ? (
          minIdx !== null ? (
            <NeglectedView
              friends={rawFriends}
              weights={weights}
              cursorIdx={cursorIdx}
              minIdx={minIdx}
              neighbors={neighbors}
              communityOf={communityOf}
              selected={selected}
              onSelect={onSelect}
              renderDetail={renderDetail}
              query={query}
              filter={neglectFilter}
            />
          ) : (
            <EmptyViz />
          )
        ) : (
          <RankView
            friends={scored}
            neighbors={neighbors}
            selected={selected}
            onSelect={onSelect}
            renderDetail={renderDetail}
            sortBy={mode}
            query={query}
          />
        )}
      </div>
    </div>
  );
}

// Inline friend detail under an expanded list row: same panel language
// as the rows above/below, scrolled into view when it opens.
function InlineDetail({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  return (
    <div ref={ref} className="anim-fade bg-[var(--surface)] px-2 pb-3 sm:px-3">
      <div className="panel overflow-hidden shadow-sm">{children}</div>
    </div>
  );
}

// Rows render in normal document flow (capped) so a row can expand its
// detail in place; search reaches everyone beyond the cap.
const RANK_ROW_CAP = 1000;

function RankView({
  friends,
  neighbors,
  selected,
  onSelect,
  renderDetail,
  sortBy,
  query,
}: {
  friends: ScoredFriend[];
  neighbors: Map<string, Set<string>>;
  selected: string | null;
  onSelect: (name: string | null) => void;
  renderDetail: (name: string) => ReactNode;
  sortBy: "score" | "mutual";
  query: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const mutualOf = useCallback(
    (name: string) => neighbors.get(name)?.size ?? 0,
    [neighbors],
  );
  const sorted = useMemo(
    () =>
      sortBy === "mutual"
        ? [...friends].sort(
            (a, b) => mutualOf(b.name) - mutualOf(a.name) || b.score - a.score,
          )
        : friends,
    [friends, sortBy, mutualOf],
  );
  // Search index: precomputed lowercase names so filtering long lists
  // per keystroke is a flat scan over plain strings.
  const searchIndex = useMemo(
    () => sorted.map((f) => ({ f, key: f.name.toLowerCase() })),
    [sorted],
  );
  const q = query.trim().toLowerCase();
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [q, sortBy]);
  const filtered = useMemo(
    () =>
      q
        ? searchIndex.filter((e) => e.key.includes(q)).map((e) => e.f)
        : sorted,
    [q, searchIndex, sorted],
  );
  const rankOf = useMemo(
    () => new Map(sorted.map((f, i) => [f.name, i])),
    [sorted],
  );
  if (friends.length === 0) return <EmptyViz />;
  const rows = filtered.slice(0, RANK_ROW_CAP);
  return (
    <div ref={scrollRef} className="absolute inset-0 overflow-y-auto bg-white">
      <div className="mx-auto max-w-3xl px-3 pb-6 pt-3 sm:px-4">
        <div className="flex items-center justify-between px-1 pb-2 text-xs text-[var(--dim)]">
          <span>點一下朋友展開明細，再點一次收合</span>
          <span className="tabular-nums">
            {filtered.length.toLocaleString()} / {friends.length.toLocaleString()} 人
          </span>
        </div>
        <ol
          className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)]"
          aria-label="朋友排行榜"
        >
          {rows.map((f) => {
            const rank = rankOf.get(f.name) ?? 0;
            const open = selected === f.name;
            const detail = open ? renderDetail(f.name) : null;
            return (
              <li
                key={f.name}
                className="border-b border-[var(--border)] last:border-b-0"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  className="list-row flex min-h-[3.4rem] w-full min-w-0 items-center gap-2.5 px-2.5 py-2 text-left sm:gap-3 sm:px-3"
                  onClick={() => onSelect(open ? null : f.name)}
                >
                  <span
                    className={`w-7 shrink-0 text-center font-display text-base font-bold tabular-nums ${
                      rank < 3 ? "text-[var(--gold)]" : "text-[var(--dim)]"
                    }`}
                  >
                    {rank + 1}
                  </span>
                  <Avatar name={f.name} size={34} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {f.name}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-[var(--dim)]">
                    共同朋友 {mutualOf(f.name)}
                  </span>
                  <span className="w-14 shrink-0 text-right font-display text-base font-bold tabular-nums sm:w-16 sm:text-lg">
                    {sortBy === "mutual"
                      ? mutualOf(f.name)
                      : Math.round(f.score).toLocaleString()}
                  </span>
                  <Chevron open={open} />
                </button>
                {detail && <InlineDetail>{detail}</InlineDetail>}
              </li>
            );
          })}
        </ol>
        {filtered.length > rows.length && (
          <p className="py-3 text-center text-xs text-[var(--dim)]">
            只列出前 {rows.length.toLocaleString()} 位（共{" "}
            {filtered.length.toLocaleString()} 位），其他朋友請用搜尋
          </p>
        )}
        {filtered.length === 0 && (
          <p className="py-8 text-center text-sm text-[var(--dim)]">
            找不到「{query.trim()}」
          </p>
        )}
      </div>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden
      className={`shrink-0 text-[var(--dim)] transition-transform duration-150 ${
        open ? "rotate-180" : ""
      }`}
    >
      <path
        d="M3 4.5 L6 7.5 L9 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

/* ---------------- Post analysis ---------------- */

function fmtDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function PostAnalysis({
  posts,
  communityOf,
  labelOf,
  isDemo,
  renderFriend,
}: {
  posts: PostView[];
  communityOf: Map<string, number>;
  labelOf: (c: number) => string;
  isDemo: boolean;
  renderFriend: (name: string, open: (name: string) => void) => ReactNode;
}) {
  const [granularity, setGranularity] = useState<"year" | "month">("year");
  const [clusterSel, setClusterSel] = useState<number | null>(null);
  const [postSel, setPostSel] = useState<string | null>(null);
  const chartWrapRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<HTMLCanvasElement | null>(null);
  const [chartW, setChartW] = useState(0);
  const [hoverSeg, setHoverSeg] = useState<{
    key: number;
    c: number;
    n: number;
    total: number;
    x: number;
    y: number;
  } | null>(null);

  // Per-post response counts by 小圈圈 (comments + reactions alike).
  const enriched = useMemo(
    () =>
      posts.map((p) => {
        const byCluster = new Map<number, number>();
        for (const r of p.responders) {
          const c = communityOf.get(r.name) ?? -1;
          byCluster.set(c, (byCluster.get(c) ?? 0) + 1);
        }
        return { post: p, byCluster, total: p.responders.length };
      }),
    [posts, communityOf],
  );

  const clusterTotals = useMemo(() => {
    const totals = new Map<number, number>();
    for (const e of enriched) {
      for (const [c, n] of e.byCluster) {
        totals.set(c, (totals.get(c) ?? 0) + n);
      }
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1]);
  }, [enriched]);

  // Chart buckets: one per year, or one per month, stacked by cluster.
  const chart = useMemo(() => {
    const buckets = new Map<number, Map<number, number>>();
    let min = Infinity;
    let max = -Infinity;
    for (const e of enriched) {
      const d = new Date(e.post.ts);
      const key =
        granularity === "year"
          ? d.getFullYear()
          : d.getFullYear() * 12 + d.getMonth();
      min = Math.min(min, key);
      max = Math.max(max, key);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = new Map();
        buckets.set(key, bucket);
      }
      for (const [c, n] of e.byCluster) {
        bucket.set(c, (bucket.get(c) ?? 0) + n);
      }
    }
    if (!Number.isFinite(min)) return { keys: [] as number[], buckets, maxTotal: 1 };
    const keys: number[] = [];
    for (let k = min; k <= max; k++) keys.push(k);
    let maxTotal = 1;
    for (const bucket of buckets.values()) {
      let sum = 0;
      for (const n of bucket.values()) sum += n;
      maxTotal = Math.max(maxTotal, sum);
    }
    return { keys, buckets, maxTotal };
  }, [enriched, granularity]);

  const clusterOrder = useMemo(
    () => clusterTotals.map(([c]) => c),
    [clusterTotals],
  );

  useEffect(() => {
    const wrap = chartWrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setChartW(entry.contentRect.width);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = chartRef.current;
    if (!canvas || chartW === 0) return;
    const H = 180;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(chartW * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, chartW, H);
    const { keys, buckets, maxTotal } = chart;
    if (keys.length === 0) return;
    const padB = 18;
    const plotH = H - padB - 6;
    const bw = chartW / keys.length;
    keys.forEach((key, i) => {
      const bucket = buckets.get(key);
      if (!bucket) return;
      let y = 6 + plotH;
      for (const c of clusterOrder) {
        const n = bucket.get(c) ?? 0;
        if (n <= 0) continue;
        const h = (n / maxTotal) * plotH;
        ctx.globalAlpha = clusterSel === null || clusterSel === c ? 0.92 : 0.13;
        ctx.fillStyle = communityColor(c);
        ctx.fillRect(i * bw + 0.5, y - h, Math.max(1, bw - 1), h);
        if (hoverSeg && hoverSeg.key === key && hoverSeg.c === c) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = "#050505";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(i * bw + 0.5, y - h, Math.max(1, bw - 1), h);
        }
        y -= h;
      }
      ctx.globalAlpha = 1;
      // Axis labels: every year in year mode; Januaries in month mode.
      const showLabel =
        granularity === "year" || key % 12 === 0;
      if (showLabel) {
        ctx.fillStyle = "#65676b";
        ctx.font = "10px 'Noto Sans TC', system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(
          String(granularity === "year" ? key : Math.floor(key / 12)),
          i * bw + 1,
          H - padB + 3,
        );
      }
    });
  }, [chart, chartW, clusterOrder, clusterSel, granularity, hoverSeg]);

  // Segment hit test shared by mouse hover and touch taps: x picks
  // the period bucket, y walks the stack from the bottom using the
  // same geometry as the draw effect.
  const onChartPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const { keys, buckets, maxTotal } = chart;
    if (keys.length === 0 || chartW === 0) {
      setHoverSeg(null);
      return;
    }
    const plotH = 180 - 18 - 6;
    const bw = chartW / keys.length;
    const i = Math.floor(px / bw);
    const key = keys[i];
    if (key === undefined || py < 6 || py > 6 + plotH) {
      setHoverSeg(null);
      return;
    }
    const bucket = buckets.get(key);
    if (!bucket) {
      setHoverSeg(null);
      return;
    }
    let total = 0;
    for (const n of bucket.values()) total += n;
    let y = 6 + plotH;
    for (const c of clusterOrder) {
      const n = bucket.get(c) ?? 0;
      if (n <= 0) continue;
      const h = (n / maxTotal) * plotH;
      if (py >= y - h && py <= y) {
        setHoverSeg({ key, c, n, total, x: px, y: py });
        return;
      }
      y -= h;
    }
    setHoverSeg(null);
  };

  // Post list: ranked by the selected circle's responses (or total).
  const ranked = useMemo(() => {
    const scoreOf = (e: (typeof enriched)[number]) =>
      clusterSel === null ? e.total : (e.byCluster.get(clusterSel) ?? 0);
    return [...enriched]
      .filter((e) => scoreOf(e) > 0)
      .sort((a, b) => scoreOf(b) - scoreOf(a) || b.post.ts - a.post.ts);
  }, [enriched, clusterSel]);

  // Topic keywords of the top posts for the selected circle: this is
  // the "what should I write to reach this circle" summary.
  const topicChips = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of ranked.slice(0, 30)) {
      for (const t of e.post.topics) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [ranked]);

  const selectedPost = enriched.find((e) => e.post.id === postSel) ?? null;
  const shownPosts = ranked.slice(0, 100);

  if (posts.length === 0) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-white p-8 text-center text-[var(--dim)]">
        {isDemo ? "沒有貼文資料。" : "封存未含自己的貼文內容，或尚無可歸屬的回應。"}
      </div>
    );
  }

  return (
    <div className="absolute inset-0 overflow-y-auto bg-white">
      {/* Chart section is full-bleed: it breaks out of the reading
          column so the bars (especially in month mode) stay wide and
          the year labels readable. */}
      <div className="px-4 pt-4 sm:px-8">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold">各小圈圈回應量</h2>
          <div
            className="flex gap-1 rounded-md border border-[var(--border)] bg-white p-1"
            role="tablist"
            aria-label="圖表粒度"
          >
            {(
              [
                ["year", "年"],
                ["month", "月"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={granularity === key}
                className={`rounded-md px-3 py-1 text-sm font-medium ${
                  granularity === key
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "text-[var(--dim)]"
                }`}
                onClick={() => {
                  setGranularity(key);
                  setHoverSeg(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div ref={chartWrapRef} className="relative mt-2">
          <canvas
            ref={chartRef}
            style={{ width: "100%", height: 180 }}
            role="img"
            aria-label="歷年各小圈圈對貼文的回應量堆疊圖"
            onPointerMove={onChartPointer}
            onPointerDown={onChartPointer}
            onPointerLeave={() => setHoverSeg(null)}
          />
          {hoverSeg && (
            <div
              className="pointer-events-none absolute top-0 z-10 w-44 rounded-lg border border-[var(--border)] bg-white/95 p-2.5 shadow-lg"
              style={{
                left: Math.min(
                  Math.max(hoverSeg.x, 92),
                  Math.max(92, chartW - 92),
                ),
                transform:
                  hoverSeg.y < 118
                    ? "translate(-50%, 24px)"
                    : "translate(-50%, -112%)",
                top: hoverSeg.y,
              }}
            >
              <div className="text-xs font-bold">
                {granularity === "year"
                  ? `${hoverSeg.key} 年`
                  : `${Math.floor(hoverSeg.key / 12)} 年 ${(hoverSeg.key % 12) + 1} 月`}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-sm">
                <span
                  aria-hidden
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: communityColor(hoverSeg.c) }}
                />
                <span className="truncate">{labelOf(hoverSeg.c)}</span>
                <span className="ml-auto font-bold tabular-nums">
                  {hoverSeg.n.toLocaleString()}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-[var(--dim)]">
                總回應 {hoverSeg.total.toLocaleString()}・占比{" "}
                {Math.round((hoverSeg.n / Math.max(1, hoverSeg.total)) * 100)}%
              </div>
            </div>
          )}
        </div>
        <p className="mt-1 text-[11px] leading-snug text-[var(--dim)]">
          回應者同時屬於多個圈子時，一律以主圈子歸類，不重複計算
          {!isDemo && "；貼文回應依時間鄰近歸屬（封存未提供貼文對應關係），小圈圈為推估"}
        </p>
      </div>
      <div className="mx-auto max-w-3xl px-4 pb-6">
        {/* Circle filter chips. */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={clusterSel === null}
            className={`rounded-md border px-3 py-1 text-sm ${
              clusterSel === null
                ? "border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                : "border-[var(--border)] text-[var(--dim)]"
            }`}
            onClick={() => setClusterSel(null)}
          >
            全部
          </button>
          {clusterTotals.map(([c, total]) => (
            <button
              key={c}
              type="button"
              aria-pressed={clusterSel === c}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1 text-sm ${
                clusterSel === c
                  ? "border-[var(--accent)] bg-[var(--surface)] font-medium"
                  : "border-[var(--border)] text-[var(--dim)]"
              }`}
              onClick={() => setClusterSel(clusterSel === c ? null : c)}
            >
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: communityColor(c) }}
              />
              {labelOf(c)}
              <span className="tabular-nums">{total}</span>
            </button>
          ))}
        </div>
        {/* Topic keywords for the selected circle. */}
        {topicChips.length > 0 && (
          <div className="mt-4">
            <h3 className="text-sm font-bold">
              {clusterSel === null ? "熱門主題" : `吸引「${labelOf(clusterSel)}」的主題`}
            </h3>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {topicChips.map(([t, n]) => (
                <span
                  key={t}
                  className="rounded-md bg-[var(--surface)] px-3 py-1 text-sm"
                >
                  #{t}
                  <span className="ml-1 text-xs text-[var(--dim)]">×{n}</span>
                </span>
              ))}
            </div>
          </div>
        )}
        {/* Ranked posts. */}
        <h3 className="mt-5 text-sm font-bold">
          {clusterSel === null
            ? "回應最多的貼文"
            : `最吸引「${labelOf(clusterSel)}」的貼文`}
        </h3>
        <ol className="mt-2 divide-y divide-[var(--border)]">
          {shownPosts.map((e) => {
            const circleN =
              clusterSel === null ? e.total : (e.byCluster.get(clusterSel) ?? 0);
            const uniqueResponders = [...new Map(e.post.responders.map((r) => [r.name, r])).values()];
            return (
              <li key={e.post.id}>
                <button
                  type="button"
                  className={`block w-full py-3 text-left ${
                    postSel === e.post.id ? "bg-[var(--surface)]" : ""
                  }`}
                  onClick={() =>
                    setPostSel(postSel === e.post.id ? null : e.post.id)
                  }
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs tabular-nums text-[var(--dim)]">
                      {fmtDate(e.post.ts)}
                    </span>
                    <span className="shrink-0 text-sm">
                      {clusterSel !== null && (
                        <span className="mr-2 font-bold text-[var(--accent)]">
                          {labelOf(clusterSel)} {circleN}
                        </span>
                      )}
                      <span className="text-[var(--dim)]">總回應 {e.total}</span>
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-3 leading-relaxed">{e.post.text}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="flex -space-x-1.5">
                      {uniqueResponders.slice(0, 10).map((r) => (
                        <span
                          key={r.name}
                          className="rounded-full ring-2 ring-white"
                        >
                          <Avatar name={r.name} size={22} />
                        </span>
                      ))}
                    </span>
                    {e.post.topics.map((t) => (
                      <span
                        key={t}
                        className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--dim)]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
        {ranked.length > shownPosts.length && (
          <p className="py-3 text-center text-sm text-[var(--dim)]">
            只顯示前 {shownPosts.length} 篇（共 {ranked.length} 篇有回應）
          </p>
        )}
        {ranked.length === 0 && (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            這個小圈圈還沒有回應過任何貼文。
          </p>
        )}
      </div>
      {/* Single-post response composition: a full-screen modal. */}
      {selectedPost && (
        <PostModal
          key={selectedPost.post.id}
          date={fmtDate(selectedPost.post.ts)}
          text={selectedPost.post.text}
          topics={selectedPost.post.topics}
          total={selectedPost.total}
          byCluster={selectedPost.byCluster}
          responders={selectedPost.post.responders}
          communityOf={communityOf}
          labelOf={labelOf}
          onClose={() => setPostSel(null)}
          renderFriend={renderFriend}
        />
      )}
    </div>
  );
}

function PostModal({
  date,
  text,
  topics,
  total,
  byCluster,
  responders,
  communityOf,
  labelOf,
  onClose,
  renderFriend,
}: {
  date: string;
  text: string;
  topics: string[];
  total: number;
  byCluster: Map<number, number>;
  responders: PostView["responders"];
  communityOf: Map<string, number>;
  labelOf: (c: number) => string;
  onClose: () => void;
  renderFriend: (name: string, open: (name: string) => void) => ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, []);
  const [tab, setTab] = useState<"comment" | "like">(
    responders.some((r) => r.kind === "comment") ? "comment" : "like",
  );
  const [picked, setPicked] = useState<string | null>(null);
  const comments = responders.filter((r) => r.kind === "comment");
  const likes = responders.filter((r) => r.kind === "like");
  const active = tab === "comment" ? comments : likes;
  const seen = new Set<string>();
  const people = active.filter((r) => {
    if (seen.has(r.name)) return false;
    seen.add(r.name);
    return true;
  });
  people.sort(
    (a, b) => (communityOf.get(a.name) ?? -1) - (communityOf.get(b.name) ?? -1),
  );
  const shown = people.slice(0, 200);
  return createPortal(
    <div
      className="anim-fade fixed inset-0 z-50 flex items-stretch justify-center bg-[#050505]/45 p-2 backdrop-blur-[2px] sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="貼文明細"
        className="anim-rise flex h-full w-full max-w-3xl flex-col overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-white text-[var(--text)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-4 py-3 sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold">貼文明細</h2>
            <p className="text-xs tabular-nums text-[var(--dim)]">
              {date}・總回應 {total.toLocaleString()}・留言 {comments.length.toLocaleString()}・讚 {likes.length.toLocaleString()}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="關閉貼文明細"
            className="btn-icon h-9 w-9"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
          <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">
            {text}
          </p>
          {topics.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {topics.map((t) => (
                <span
                  key={t}
                  className="rounded-md bg-[var(--surface)] px-2.5 py-0.5 text-xs text-[var(--dim)]"
                >
                  #{t}
                </span>
              ))}
            </div>
          )}

          <h3 className="mt-6 text-sm font-bold">各圈子回應比例</h3>
          <div className="panel mt-2 space-y-3 bg-[var(--surface)] p-4">
            {[...byCluster.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([c, n]) => (
                <div key={c}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: communityColor(c) }}
                      />
                      <span className="truncate">{labelOf(c)}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-[var(--dim)]">
                      {n}・{Math.round((n / Math.max(1, total)) * 100)}%
                    </span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-white">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(2, (n / Math.max(1, total)) * 100)}%`,
                        backgroundColor: communityColor(c),
                      }}
                    />
                  </div>
                </div>
              ))}
          </div>

          <div className="seg mt-6" role="tablist" aria-label="回應者">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "comment"}
              className="seg-btn flex-1 px-3 py-1.5 text-sm"
              onClick={() => setTab("comment")}
            >
              留言 {comments.length.toLocaleString()}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "like"}
              className="seg-btn flex-1 px-3 py-1.5 text-sm"
              onClick={() => setTab("like")}
            >
              讚 {likes.length.toLocaleString()}
            </button>
          </div>
          <p className="mt-2 text-xs tabular-nums text-[var(--dim)]">
            {people.length.toLocaleString()} 位
            {active.length !== people.length
              ? `・${active.length.toLocaleString()} 則`
              : ""}
          </p>
          {shown.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--dim)]">
              {tab === "comment" ? "這則貼文沒有留言。" : "這則貼文沒有讚。"}
            </p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {shown.map((r) => (
                <button
                  key={r.name}
                  type="button"
                  className="btn-ghost max-w-full py-1 pl-1.5 pr-3 text-sm font-normal"
                  onClick={() => setPicked(r.name)}
                >
                  <Avatar name={r.name} size={20} />
                  <span className="truncate">{r.name}</span>
                </button>
              ))}
              {people.length > shown.length && (
                <span className="self-center text-xs text-[var(--dim)]">
                  只顯示前 {shown.length} 位（共 {people.length} 位）
                </span>
              )}
            </div>
          )}
          {picked && (
            <FriendDetailModal stacked onClose={() => setPicked(null)}>
              {renderFriend(picked, (name) => setPicked(name || null))}
            </FriendDetailModal>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function FriendDetailModal({
  children,
  onClose,
  stacked = false,
}: {
  children: ReactNode;
  onClose: () => void;
  stacked?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
    };
  }, []);
  return createPortal(
    <div
      className={`anim-fade fixed inset-0 flex items-stretch justify-center bg-[#050505]/45 p-2 backdrop-blur-[2px] sm:p-6 ${stacked ? "z-[60]" : "z-50"}`}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="朋友明細"
        className="anim-rise flex h-full w-full max-w-lg flex-col overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-white text-[var(--text)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-end border-b border-[var(--border)] px-3 py-2">
          <button
            ref={closeRef}
            type="button"
            aria-label="關閉朋友明細"
            className="btn-icon h-9 w-9"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------------- Circles （小圈圈 page) ---------------- */

interface GroupMember {
  name: string;
  role: "primary" | "secondary";
}

interface CircleGroupView {
  key: CircleKey;
  id?: string;
  index: number;
  label: string;
  named: boolean;
  members: GroupMember[];
  activity: number;
}

function GroupActivityBar({ value, max }: { value: number; max: number }) {
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--space-surface-alt)]">
        <span
          className="block h-full rounded-full bg-[var(--gold)]"
          style={{ width: `${Math.max(3, (value / max) * 100)}%` }}
        />
      </span>
      <span className="tabular-nums text-[var(--dim)]">
        {Math.round(value).toLocaleString()}
      </span>
    </span>
  );
}

/* One member row inside a group card: drag handle (pointer drag to
   another card), name (tap → friend detail), role badge, a remove
   button, and an expandable 調整 panel with the menu fallback for
   moving the main circle / adding an additional circle — the touch-
   friendly path that needs no dragging. */
function MemberRow({
  member,
  group,
  circleOptions,
  membershipOf,
  primaryOverrideOf,
  open,
  onToggleOpen,
  onDragStart,
  onSetPrimary,
  onAddSecondary,
  onRemoveSecondary,
  onClearMembership,
  onSelectFriend,
}: {
  member: GroupMember;
  group: CircleGroupView;
  circleOptions: { key: CircleKey; label: string }[];
  membershipOf: (friend: string) => { primary: CircleKey; secondary: CircleKey[] };
  primaryOverrideOf: (friend: string) => CircleKey | null;
  open: boolean;
  onToggleOpen: () => void;
  onDragStart: (name: string, e: React.PointerEvent) => void;
  onSetPrimary: (friend: string, key: CircleKey | null) => void;
  onAddSecondary: (friend: string, key: CircleKey) => void;
  onRemoveSecondary: (friend: string, key: CircleKey) => void;
  onClearMembership: (friend: string) => void;
  onSelectFriend: (name: string) => void;
}) {
  const m = membershipOf(member.name);
  const isPrimaryHere = member.role === "primary";
  // The ✕ on a row: an additional membership is simply removed; a main
  // membership that came from a manual setting returns to automatic.
  // A main membership that IS the computed automatic circle can't be
  // "removed" (the friend has to live somewhere) — no ✕ then.
  const removable =
    !isPrimaryHere || primaryOverrideOf(member.name) === group.key;
  const moveOptions = circleOptions.filter((o) => o.key !== m.primary);
  const addOptions = circleOptions.filter(
    (o) => o.key !== m.primary && !m.secondary.includes(o.key),
  );
  return (
    <div className="py-1">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={`拖曳 ${member.name} 到其他圈子`}
          title="拖曳改圈子（按住 Shift 放開＝加入為附加圈子）"
          className="shrink-0 cursor-grab touch-none px-1 py-2 text-base leading-none text-[var(--dim)]"
          onPointerDown={(e) => onDragStart(member.name, e)}
        >
          ⋮⋮
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => onSelectFriend(member.name)}
        >
          <Avatar name={member.name} size={26} />
          <span className="min-w-0 truncate text-sm">{member.name}</span>
        </button>
        <span
          className={
            isPrimaryHere
              ? "shrink-0 rounded-md bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--on-accent)]"
              : "shrink-0 rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--dim)]"
          }
        >
          {isPrimaryHere ? "主圈子" : "附加"}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1 text-xs"
          aria-expanded={open}
          onClick={onToggleOpen}
        >
          調整
        </button>
        {removable && (
          <button
            type="button"
            aria-label={
              isPrimaryHere
                ? `把 ${member.name} 的主圈子改回自動分群`
                : `把 ${member.name} 移出 ${group.label}（附加）`
            }
            className="shrink-0 px-1.5 py-1 text-[var(--dim)]"
            onClick={() => {
              if (isPrimaryHere) onSetPrimary(member.name, null);
              else onRemoveSecondary(member.name, group.key);
            }}
          >
            ✕
          </button>
        )}
      </div>
      {open && (
        <div className="mb-1 ml-9 mt-1.5 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] p-2.5">
          <select
            aria-label={`移動 ${member.name} 的主圈子`}
            value=""
            onChange={(e) => {
              if (e.target.value) onSetPrimary(member.name, e.target.value);
            }}
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-white px-3 py-1 text-sm"
          >
            <option value="">移動主圈子到…</option>
            {moveOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            aria-label={`把 ${member.name} 加入附加圈子`}
            value=""
            onChange={(e) => {
              if (e.target.value) onAddSecondary(member.name, e.target.value);
            }}
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-white px-3 py-1 text-sm"
          >
            <option value="">加入附加圈子…</option>
            {addOptions.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          {!isPrimaryHere && (
            <button
              type="button"
              className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--on-accent)]"
              onClick={() => onSetPrimary(member.name, group.key)}
            >
              設為主圈子
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-[var(--border)] px-3 py-1 text-xs text-[var(--dim)]"
            onClick={() => onClearMembership(member.name)}
          >
            清除手動設定
          </button>
        </div>
      )}
    </div>
  );
}

/* One group card (manual or automatic): header with rename, member
   count split 主／附加， activity, an expandable searchable member
   list (paged), and — for manual circles — the add-friend search.
   The whole card is a drag-drop target (data-drop-key). */
function GroupCard({
  group,
  manual,
  maxActivity,
  allFriends,
  circleOptions,
  membershipOf,
  primaryOverrideOf,
  editing,
  editName,
  dropOver,
  dragName,
  onEditName,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onResetName,
  onDelete,
  onDragStart,
  onSetPrimary,
  onAddSecondary,
  onRemoveSecondary,
  onClearMembership,
  onSelectFriend,
  scoreOf,
  joined,
}: {
  group: CircleGroupView;
  manual: boolean;
  maxActivity: number;
  allFriends: ScoredFriend[];
  circleOptions: { key: CircleKey; label: string }[];
  membershipOf: (friend: string) => { primary: CircleKey; secondary: CircleKey[] };
  primaryOverrideOf: (friend: string) => CircleKey | null;
  editing: boolean;
  editName: string;
  dropOver: string | null;
  dragName: string | null;
  onEditName: (v: string) => void;
  onStartEdit: () => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onResetName: () => void;
  onDelete: () => void;
  onDragStart: (name: string, e: React.PointerEvent) => void;
  onSetPrimary: (friend: string, key: CircleKey | null) => void;
  onAddSecondary: (friend: string, key: CircleKey) => void;
  onRemoveSecondary: (friend: string, key: CircleKey) => void;
  onClearMembership: (friend: string) => void;
  onSelectFriend: (name: string) => void;
  scoreOf: (name: string) => number;
  joined: (name: string) => boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [showCount, setShowCount] = useState(60);
  const [openMember, setOpenMember] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const activePreview = group.members
    .filter((m) => joined(m.name) && scoreOf(m.name) > 0)
    .sort((a, b) => scoreOf(b.name) - scoreOf(a.name));
  const primaryCount = group.members.filter((m) => m.role === "primary").length;
  const secondaryCount = group.members.length - primaryCount;
  const q = query.trim();
  const filtered = q
    ? group.members.filter((m) => m.name.includes(q))
    : group.members;
  const shown = filtered.slice(0, showCount);
  const isDropTarget = dropOver === group.key && dragName !== null;
  const addResults = adding
    ? allFriends
        .filter((f) => !addQuery.trim() || f.name.includes(addQuery.trim()))
        .slice(0, 30)
    : [];
  return (
    <section
      data-drop-key={group.key}
      className="rounded-[var(--radius)] border p-4 transition-colors"
      style={{
        borderColor: isDropTarget ? "var(--accent)" : "var(--border)",
        backgroundColor: isDropTarget ? "#e7f3ff" : "#ffffff",
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          aria-hidden
          className="h-3 w-3 shrink-0 rounded-full"
          style={{ backgroundColor: communityColor(group.index) }}
        />
        {editing ? (
          <>
            <input
              type="text"
              value={editName}
              maxLength={50}
              aria-label="圈子名稱"
              onChange={(e) => onEditName(e.target.value)}
              onCompositionEnd={(e) => markImeEnded(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || enterIsImeConfirm(e)) return;
                onSaveEdit();
              }}
              className="min-w-0 flex-1 rounded-md border border-[var(--border)] px-3 py-1 text-sm outline-none"
            />
            <button
              type="button"
              className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm font-medium text-[var(--on-accent)]"
              onClick={onSaveEdit}
            >
              儲存
            </button>
            <button
              type="button"
              className="rounded-md border border-[var(--border)] px-3 py-1 text-sm text-[var(--dim)]"
              onClick={onCancelEdit}
            >
              取消
            </button>
            {!manual && group.named && (
              <button
                type="button"
                className="rounded-md border border-[var(--border)] px-3 py-1 text-sm text-[var(--dim)]"
                onClick={onResetName}
              >
                恢復預設名稱
              </button>
            )}
          </>
        ) : (
          <>
            <h3 className="font-display text-base font-bold">{group.label}</h3>
            <span className="text-sm text-[var(--dim)]">
              {group.members.length} 人
              {secondaryCount > 0 &&
                `（主 ${primaryCount} · 附加 ${secondaryCount}）`}
            </span>
            <span className="ml-auto flex gap-1.5">
              <button
                type="button"
                className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                成員
              </button>
              {manual && (
                <button
                  type="button"
                  className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
                  aria-expanded={adding}
                  onClick={() => {
                    setAdding((v) => !v);
                    setAddQuery("");
                  }}
                >
                  加朋友
                </button>
              )}
              <button
                type="button"
                className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
                onClick={onStartEdit}
              >
                改名
              </button>
              {manual &&
                (confirmDelete ? (
                  <button
                    type="button"
                    className="rounded-md bg-[var(--accent)] px-3 py-1 text-sm font-medium text-[var(--on-accent)]"
                    onClick={() => {
                      onDelete();
                      setConfirmDelete(false);
                    }}
                  >
                    確定刪除？
                  </button>
                ) : (
                  <button
                    type="button"
                    className="rounded-md border border-[var(--border)] px-3 py-1 text-sm text-[var(--dim)]"
                    onClick={() => setConfirmDelete(true)}
                  >
                    刪除
                  </button>
                ))}
            </span>
          </>
        )}
      </div>
      <div className="mt-2 flex items-center gap-2 text-sm">
        <span className="text-[var(--dim)]">活躍度</span>
        <GroupActivityBar value={group.activity} max={maxActivity} />
      </div>
      {!expanded && (
        <div className="mt-2.5">
          <p className="text-[11px] text-[var(--dim)]">近一年較活躍</p>
          {activePreview.length === 0 ? (
            <p className="mt-1 text-xs text-[var(--dim)]">這段時間沒有互動</p>
          ) : (
            <div className="mt-1 flex flex-wrap gap-1">
              {activePreview.slice(0, 14).map((m) => (
                <button
                  key={m.name}
                  type="button"
                  aria-label={`查看 ${m.name}`}
                  title={`${m.name}・${Math.round(scoreOf(m.name)).toLocaleString()} 分`}
                  onClick={() => onSelectFriend(m.name)}
                >
                  <Avatar name={m.name} size={30} />
                </button>
              ))}
              {activePreview.length > 14 && (
                <span className="self-center text-xs text-[var(--dim)]">
                  +{activePreview.length - 14}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {expanded && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShowCount(60);
            }}
            placeholder="搜尋成員"
            aria-label={`搜尋 ${group.label} 的成員`}
            className="w-full rounded-md border border-[var(--border)] bg-white px-4 py-1.5 text-sm outline-none"
          />
          <div className="mt-1 max-h-[430px] divide-y divide-[var(--border)] overflow-y-auto">
            {shown.map((m) => (
              <MemberRow
                key={`${m.role}-${m.name}`}
                member={m}
                group={group}
                circleOptions={circleOptions}
                membershipOf={membershipOf}
                primaryOverrideOf={primaryOverrideOf}
                open={openMember === m.name}
                onToggleOpen={() =>
                  setOpenMember(openMember === m.name ? null : m.name)
                }
                onDragStart={onDragStart}
                onSetPrimary={onSetPrimary}
                onAddSecondary={onAddSecondary}
                onRemoveSecondary={onRemoveSecondary}
                onClearMembership={onClearMembership}
                onSelectFriend={onSelectFriend}
              />
            ))}
            {filtered.length === 0 && (
              <p className="py-3 text-center text-sm text-[var(--dim)]">
                找不到成員
              </p>
            )}
          </div>
          {filtered.length > shown.length && (
            <button
              type="button"
              className="mt-2 w-full rounded-md border border-[var(--border)] px-3 py-1.5 text-sm"
              onClick={() => setShowCount((c) => c + 60)}
            >
              顯示更多（還有 {filtered.length - shown.length} 位）
            </button>
          )}
        </div>
      )}
      {manual && adding && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <input
            type="search"
            value={addQuery}
            onChange={(e) => setAddQuery(e.target.value)}
            placeholder="搜尋朋友加入"
            aria-label={`搜尋朋友加入 ${group.label}`}
            className="w-full rounded-md border border-[var(--border)] bg-white px-4 py-1.5 text-sm outline-none"
          />
          <div className="mt-2 max-h-56 divide-y divide-[var(--border)] overflow-y-auto">
            {addResults.map((f) => {
              const m = membershipOf(f.name);
              const here =
                m.primary === group.key || m.secondary.includes(group.key);
              return (
                <div key={f.name} className="flex items-center gap-2.5 py-1.5">
                  <Avatar name={f.name} size={26} />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {f.name}
                  </span>
                  {here ? (
                    <span className="shrink-0 text-xs text-[var(--dim)]">
                      已在本組
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="shrink-0 rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--on-accent)]"
                        onClick={() => onSetPrimary(f.name, group.key)}
                      >
                        設為主圈子
                      </button>
                      <button
                        type="button"
                        className="shrink-0 rounded-md border border-[var(--border)] px-3 py-1 text-xs"
                        onClick={() => onAddSecondary(f.name, group.key)}
                      >
                        加入附加
                      </button>
                    </>
                  )}
                </div>
              );
            })}
            {addResults.length === 0 && (
              <p className="py-3 text-center text-sm text-[var(--dim)]">
                找不到朋友
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function CirclesView({
  manualGroups,
  autoGroups,
  allFriends,
  circleOptions,
  membershipOf,
  primaryOverrideOf,
  isDemo,
  onCreate,
  onRename,
  onDelete,
  onRenameAuto,
  onSetPrimary,
  onAddSecondary,
  onRemoveSecondary,
  onClearMembership,
  onSelectFriend,
  cursorIdx,
  sinceIdxOf,
}: {
  manualGroups: CircleGroupView[];
  autoGroups: CircleGroupView[];
  allFriends: ScoredFriend[];
  circleOptions: { key: CircleKey; label: string }[];
  membershipOf: (friend: string) => { primary: CircleKey; secondary: CircleKey[] };
  primaryOverrideOf: (friend: string) => CircleKey | null;
  isDemo: boolean;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onRenameAuto: (index: number, name: string | null) => void;
  onSetPrimary: (friend: string, key: CircleKey | null) => void;
  onAddSecondary: (friend: string, key: CircleKey) => void;
  onRemoveSecondary: (friend: string, key: CircleKey) => void;
  onClearMembership: (friend: string) => void;
  onSelectFriend: (name: string) => void;
  cursorIdx: number;
  sinceIdxOf: Map<string, number | null>;
}) {
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const maxActivity = Math.max(
    1,
    ...manualGroups.map((g) => g.activity),
    ...autoGroups.map((g) => g.activity),
  );

  const create = () => {
    const name = newName.trim();
    if (!name) {
      setNewError("先輸入群組名稱");
      return;
    }
    setNewError("");
    setNewName("");
    onCreate(name);
  };

  /* Member drag-and-drop between cards (mouse + touch via pointer
     events): dragging starts from the row's handle; the card under the
     pointer highlights; dropping moves the friend's MAIN circle, or —
     with Shift/Alt held — adds the target as an additional circle.
     Dropping on the 未分組 zone clears every manual setting. */
  const dragRef = useRef<{
    name: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const [drag, setDrag] = useState<{
    name: string;
    x: number;
    y: number;
    over: string | null;
  } | null>(null);
  const dragStateRef = useRef<typeof drag>(null);
  dragStateRef.current = drag;

  const dropKeyAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y);
    const host = el?.closest("[data-drop-key]");
    return host?.getAttribute("data-drop-key") ?? null;
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 7) return;
        d.active = true;
      }
      setDrag({
        name: d.name,
        x: e.clientX,
        y: e.clientY,
        over: dropKeyAt(e.clientX, e.clientY),
      });
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      const cur = dragStateRef.current;
      setDrag(null);
      if (!d || !d.active || !cur) return;
      const over = dropKeyAt(e.clientX, e.clientY) ?? cur.over;
      if (!over) return;
      if (over === "__clear__") {
        onClearMembership(d.name);
      } else if (e.shiftKey || e.altKey) {
        onAddSecondary(d.name, over);
      } else {
        onSetPrimary(d.name, over);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [onClearMembership, onAddSecondary, onSetPrimary]);

  const startDrag = useCallback((name: string, e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    dragRef.current = {
      name,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
  }, []);

  const scoreOf = (name: string) =>
    allFriends.find((f) => f.name === name)?.score ?? 0;
  const joined = (name: string) => {
    const since = sinceIdxOf.get(name);
    return since == null || since <= cursorIdx;
  };
  const cardProps = {
    maxActivity,
    allFriends,
    scoreOf,
    joined,
    circleOptions,
    membershipOf,
    primaryOverrideOf,
    dropOver: drag?.over ?? null,
    dragName: drag?.name ?? null,
    onDragStart: startDrag,
    onSetPrimary,
    onAddSecondary,
    onRemoveSecondary,
    onClearMembership,
    onSelectFriend,
  };
  const editProps = (g: CircleGroupView, manual: boolean) => ({
    editing: editingKey === g.key,
    editName,
    onEditName: setEditName,
    onStartEdit: () => {
      setEditingKey(g.key);
      setEditName(g.label);
    },
    onSaveEdit: () => {
      const name = editName.trim();
      if (name) {
        if (manual && g.id) onRename(g.id, name);
        else onRenameAuto(g.index, name);
      }
      setEditingKey(null);
    },
    onCancelEdit: () => setEditingKey(null),
    onResetName: () => {
      onRenameAuto(g.index, null);
      setEditingKey(null);
    },
    onDelete: () => {
      if (g.id) onDelete(g.id);
    },
  });

  return (
    <div className="absolute inset-0 overflow-y-auto bg-white">
      <div className="mx-auto max-w-3xl px-4 pb-6 pt-4">
        <h2 className="font-display text-lg font-bold">我的群組</h2>
        <div className="mt-2 flex items-center gap-2">
          <input
            type="text"
            value={newName}
            maxLength={50}
            onChange={(e) => setNewName(e.target.value)}
            onCompositionEnd={(e) => markImeEnded(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || enterIsImeConfirm(e)) return;
              create();
            }}
            placeholder="新群組名稱"
            aria-label="新群組名稱"
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-white px-4 py-1.5 text-sm outline-none"
          />
          <button
            type="button"
            className="shrink-0 rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)]"
            onClick={create}
          >
            建立群組
          </button>
        </div>
        {newError && (
          <p role="alert" className="mt-1.5 text-sm text-[var(--accent)]">
            {newError}
          </p>
        )}
        <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
          每位朋友有一個主圈子（決定關係圖的位置與顏色），也可以同時屬於多個附加圈子。
          展開「成員」後，拖曳名字左邊的手把就能把朋友移到另一個圈子（按住 Shift
          放開＝加入為附加圈子）；不方便拖曳時，點成員的「調整」用選單改也可以。
        </p>

        {manualGroups.length === 0 && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            還沒有自訂群組。建立後展開任一圈子的「成員」，就能搜尋朋友加入，或把成員拖到其他圈子改分群。
          </p>
        )}
        <div className="mt-3 space-y-3">
          {manualGroups.map((g) => (
            <GroupCard
              key={g.key}
              group={g}
              manual
              {...cardProps}
              {...editProps(g, true)}
            />
          ))}
        </div>

        <div
          data-drop-key="__clear__"
          className="mt-3 rounded-[var(--radius)] border border-dashed p-4 text-center text-sm transition-colors"
          style={{
            borderColor:
              drag?.over === "__clear__" ? "var(--accent)" : "var(--border)",
            backgroundColor: drag?.over === "__clear__" ? "#e7f3ff" : "#ffffff",
            color: "var(--dim)",
          }}
        >
          未分組區：把朋友拖到這裡放開，清掉他的主圈子指定與附加圈子，完全回到自動分群。
        </div>

        <h2 className="mt-7 font-display text-lg font-bold">自動小圈圈</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          {isDemo
            ? "示範資料：圈子名稱是虛構範例。點「改名」可換成你自己的名字，會存下來並同步到關係圖與貼文分析。"
            : "依朋友連帶自動分群；系統只給編號名稱（圈子 1、圈子 2…），不猜測圈子的性質。點「改名」換成你的名字，會存下來並同步到關係圖與貼文分析。把朋友的主圈子改到自訂群組後，以自訂群組為準。"}
        </p>
        <div className="mt-3 space-y-3">
          {autoGroups.map((g) => (
            <GroupCard
              key={g.key}
              group={g}
              manual={false}
              {...cardProps}
              {...editProps(g, false)}
            />
          ))}
        </div>
      </div>
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 flex items-center gap-2 rounded-md border border-[var(--accent)] bg-white py-1 pl-1 pr-3 text-sm shadow-lg"
          style={{ left: drag.x + 12, top: drag.y + 14 }}
        >
          <Avatar name={drag.name} size={24} />
          {drag.name}
          <span className="text-xs text-[var(--dim)]">
            {drag.over === "__clear__"
              ? "放開＝回到自動分群"
              : drag.over
                ? "放開＝移動主圈子"
                : ""}
          </span>
        </div>
      )}
    </div>
  );
}


/* ---------------- Neglected important friends ---------------- */

interface NeglectInfo {
  name: string;
  months: FriendMonth[];
  peak12: number;
  peakMonthIdx: number;
  peakMonthRaw: number;
  recent12: number;
  lastIdx: number | null;
  monthsSince: number;
  decline: number;
  receivedAll: number;
  givenAll: number;
  ratio: number;
  mutual: number;
  bridgeCommunities: number;
  score: number;
  tags: string[];
}

function MonthlySparkline({
  months,
  weights,
  minIdx,
  maxIdx,
}: {
  months: FriendMonth[];
  weights: Weights;
  minIdx: number;
  maxIdx: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth;
    const h = 56;
    if (w === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const span = Math.max(1, maxIdx - minIdx + 1);
    const byIdx = new Map<number, number>();
    let maxV = 0;
    let peakIdx = minIdx;
    for (const m of months) {
      const idx = monthIdxOf(m.year, m.month);
      if (idx < minIdx || idx > maxIdx) continue;
      const v = periodScore(m, weights);
      byIdx.set(idx, v);
      if (v > maxV) {
        maxV = v;
        peakIdx = idx;
      }
    }
    if (maxV <= 0) return;
    const bw = w / span;
    for (const [idx, v] of byIdx) {
      if (v <= 0) continue;
      const bh = Math.max(1.5, (v / maxV) * (h - 8));
      ctx.fillStyle = idx === peakIdx ? "#0866ff" : "#1877f2";
      ctx.globalAlpha = idx === peakIdx ? 1 : 0.65;
      ctx.fillRect((idx - minIdx) * bw, h - bh, Math.max(1, bw - 0.5), bh);
    }
    ctx.globalAlpha = 1;
  }, [months, weights, minIdx, maxIdx]);
  return (
    <canvas
      ref={canvasRef}
      style={{ width: "100%", height: 56 }}
      role="img"
      aria-label="逐月互動衰退曲線（金色為高峰月）"
    />
  );
}

type NeglectFilter = "all" | "peak" | "mutual" | "initiative";

function NeglectedView({
  friends,
  weights,
  cursorIdx,
  minIdx,
  neighbors,
  communityOf,
  selected,
  onSelect,
  renderDetail,
  query,
  filter,
}: {
  friends: Dataset["friends"];
  weights: Weights;
  cursorIdx: number;
  minIdx: number;
  neighbors: Map<string, Set<string>>;
  communityOf: Map<string, number>;
  selected: string | null;
  onSelect: (name: string | null) => void;
  renderDetail: (name: string) => ReactNode;
  query: string;
  filter: NeglectFilter;
}) {
  // The expanded row IS the selected friend: one tap opens the decline
  // curve and the full friend detail right under the row.
  const expanded = selected;
  // One-line explanation of the 被忽略指數， shown while hovering /
  // after tapping the score label in any row.
  const [helpOpen, setHelpOpen] = useState(false);

  const infos = useMemo<(NeglectInfo & { eligible: boolean })[]>(() => {
    const span = Math.max(1, cursorIdx - minIdx + 1);
    const raw: Omit<NeglectInfo, "score" | "tags">[] = [];
    let maxPeak12 = 1;
    let maxMutual = 1;
    let maxBridge = 1;
    let maxReceived = 1;
    for (const friend of friends) {
      const dense = new Array<number>(span).fill(0);
      let lastIdx: number | null = null;
      let peakMonthIdx = minIdx;
      let peakMonthRaw = 0;
      let receivedAll = 0;
      let givenAll = 0;
      for (const m of friend.months) {
        const idx = monthIdxOf(m.year, m.month);
        if (idx < minIdx || idx > cursorIdx) continue;
        const v = periodScore(m, weights);
        dense[idx - minIdx] = v;
        const rawCount =
          m.likes + m.comments + m.msgSent + m.msgReceived + m.wall;
        if (rawCount > 0) {
          lastIdx = idx;
          if (rawCount > peakMonthRaw) {
            peakMonthRaw = rawCount;
            peakMonthIdx = idx;
          }
        }
        receivedAll += m.comments + m.likes + m.msgReceived;
        givenAll += m.msgSent + m.wall;
      }
      // Trailing-12-month peak via prefix sums.
      let peak12 = 0;
      let run = 0;
      for (let i = 0; i < span; i++) {
        run += dense[i] ?? 0;
        if (i >= 12) run -= dense[i - 12] ?? 0;
        if (run > peak12) peak12 = run;
      }
      const recent12 = dense
        .slice(Math.max(0, span - 12))
        .reduce((a, b) => a + b, 0);
      const monthsSince = lastIdx === null ? span : cursorIdx - lastIdx;
      const decline =
        peak12 > 0 ? Math.min(1, Math.max(0, 1 - recent12 / peak12)) : 0;
      const mutual = neighbors.get(friend.name)?.size ?? 0;
      const comms = new Set<number>();
      for (const n of neighbors.get(friend.name) ?? []) {
        comms.add(communityOf.get(n) ?? -1);
      }
      const bridgeCommunities = comms.size;
      maxPeak12 = Math.max(maxPeak12, peak12);
      maxMutual = Math.max(maxMutual, mutual);
      maxBridge = Math.max(maxBridge, bridgeCommunities);
      maxReceived = Math.max(maxReceived, receivedAll);
      raw.push({
        name: friend.name,
        months: friend.months,
        peak12,
        peakMonthIdx,
        peakMonthRaw,
        recent12,
        lastIdx,
        monthsSince,
        decline,
        receivedAll,
        givenAll,
        ratio: receivedAll / Math.max(1, givenAll),
        mutual,
        bridgeCommunities,
      });
    }
    const logNorm = (v: number, max: number) =>
      Math.log1p(v) / Math.log1p(max);
    return raw
      .map((r) => {
        const hist = logNorm(r.peak12, maxPeak12);
        const net = Math.sqrt(r.mutual / maxMutual);
        const bridge = r.bridgeCommunities / maxBridge;
        const init = logNorm(r.receivedAll, maxReceived);
        const recency = Math.min(1, r.monthsSince / 30);
        const lowInit =
          r.receivedAll >= 20
            ? Math.min(1, Math.max(0, 1 - r.givenAll / r.receivedAll))
            : 0;
        let score: number;
        let eligible = r.peak12 > 0;
        if (filter === "peak") {
          eligible = eligible && hist >= 0.3;
          score = hist * (0.55 * r.decline + 0.45 * recency);
        } else if (filter === "mutual") {
          eligible = eligible && r.mutual >= 5;
          score = net * (0.4 + 0.6 * Math.max(r.decline, recency));
        } else if (filter === "initiative") {
          eligible = eligible && r.receivedAll >= 30 && r.ratio >= 1.6;
          score = init * (0.35 + 0.65 * lowInit) * (0.5 + 0.5 * recency);
        } else {
          const imp = 0.38 * hist + 0.24 * net + 0.14 * bridge + 0.24 * init;
          const neg = 0.4 * r.decline + 0.35 * recency + 0.25 * lowInit;
          score = imp * (0.25 + 0.75 * neg);
        }
        const tags: string[] = [];
        if (r.peakMonthRaw >= 15) {
          tags.push(`曾單月互動 ${r.peakMonthRaw} 次`);
        }
        if (r.monthsSince >= 12) {
          tags.push(
            r.monthsSince >= 24
              ? `已 ${Math.floor(r.monthsSince / 12)} 年沒互動`
              : `已 ${r.monthsSince} 個月沒互動`,
          );
        }
        if (r.decline >= 0.7 && r.peak12 > 0) {
          tags.push(`近期剩高峰的 ${Math.max(0, Math.round((1 - r.decline) * 100))}%`);
        }
        if (r.mutual >= 8) tags.push(`共同朋友 ${r.mutual} 位`);
        if (r.bridgeCommunities >= 3) {
          tags.push(`連結 ${r.bridgeCommunities} 個圈子`);
        }
        if (r.ratio >= 2 && r.receivedAll >= 30) {
          tags.push("他常來互動，你很少回");
        }
        return { ...r, score, tags: tags.slice(0, 3), eligible };
      })
      .filter((r) => r.eligible && r.score > 0)
      .sort((a, b) => b.score - a.score);
  }, [friends, weights, cursorIdx, minIdx, neighbors, communityOf, filter]);

  const nq = query.trim().toLowerCase();
  const shown = (nq
    ? infos.filter((r) => r.name.toLowerCase().includes(nq))
    : infos
  ).slice(0, 100);
  return (
    <div className="absolute inset-0 overflow-y-auto bg-white">
      <div className="mx-auto max-w-3xl px-3 pb-6 pt-3 sm:px-4">
        <div className="flex items-center justify-between px-1 pb-2 text-xs text-[var(--dim)]">
          <span>點一下朋友展開明細，再點一次收合</span>
          <span className="tabular-nums">{shown.length} 位</span>
        </div>
        {helpOpen && (
          <p className="anim-fade mb-2 rounded-lg bg-[var(--surface)] px-3 py-2 text-xs leading-snug text-[var(--dim)]">
            被忽略指數（0–100）：歷史高峰、共同朋友、橋樑角色、對方主動程度、距最後互動時間與衰退幅度加權的綜合分數。
          </p>
        )}
        {shown.length === 0 ? (
          <div className="panel bg-[var(--surface)] px-6 py-10 text-center">
            <p className="font-display text-base font-bold">暫無資料</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              這個條件下沒有符合的朋友。
            </p>
          </div>
        ) : (
        <ol className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)]">
          {shown.map((info, i) => {
            const open = expanded === info.name;
            const detail = open ? renderDetail(info.name) : null;
            return (
            <li
              key={info.name}
              className="border-b border-[var(--border)] last:border-b-0"
            >
              <button
                type="button"
                className="list-row block w-full px-2.5 py-3 text-left sm:px-3"
                aria-expanded={open}
                onClick={() => onSelect(open ? null : info.name)}
              >
                <span className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                  <span
                    className={`w-7 shrink-0 text-center font-display text-base font-bold tabular-nums ${
                      i < 3 ? "text-[var(--gold)]" : "text-[var(--dim)]"
                    }`}
                  >
                    {i + 1}
                  </span>
                  <Avatar name={info.name} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {info.name}
                    </span>
                    <span className="block truncate text-xs tabular-nums text-[var(--dim)]">
                      最後互動{" "}
                      {info.lastIdx === null ? "—" : fmtMonth(info.lastIdx)}
                      ・高峰 {fmtMonth(info.peakMonthIdx)}
                    </span>
                  </span>
                  <span
                    className="flex shrink-0 cursor-help flex-col items-end"
                    title="被忽略指數（0–100）：歷史高峰、共同朋友、橋樑角色、對方主動程度、距最後互動時間與衰退幅度加權"
                    onMouseEnter={() => setHelpOpen(true)}
                    onMouseLeave={() => setHelpOpen(false)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHelpOpen((v) => !v);
                    }}
                  >
                    <span className="font-display text-lg font-bold leading-none tabular-nums">
                      {Math.round(info.score * 100)}
                    </span>
                    <span className="mt-1 text-[10px] leading-none text-[var(--dim)]">
                      被忽略指數
                    </span>
                  </span>
                  <Chevron open={open} />
                </span>
                {info.tags.length > 0 && (
                  <span className="mt-2 flex flex-wrap gap-1.5 pl-[2.375rem] sm:pl-10">
                    {info.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-md border border-[var(--border)] bg-white px-2.5 py-0.5 text-xs text-[var(--dim)]"
                      >
                        {t}
                      </span>
                    ))}
                  </span>
                )}
              </button>
              {open && (
                <div className="anim-fade bg-[var(--surface)] px-2 pb-3 sm:px-3">
                  <div className="px-1 pb-3 pt-1">
                    <MonthlySparkline
                      months={info.months}
                      weights={weights}
                      minIdx={minIdx}
                      maxIdx={cursorIdx}
                    />
                    <p className="mt-1.5 text-xs tabular-nums text-[var(--dim)]">
                      高峰一年 {Math.round(info.peak12)} 分・近一年{" "}
                      {Math.round(info.recent12)} 分・他主動{" "}
                      {info.receivedAll} 次／我主動 {info.givenAll} 次
                    </p>
                  </div>
                  {detail && (
                    <div className="panel overflow-hidden shadow-sm">{detail}</div>
                  )}
                </div>
              )}
            </li>
            );
          })}
        </ol>
        )}
        {infos.length > shown.length && (
          <p className="py-3 text-center text-xs text-[var(--dim)]">
            只顯示前 {shown.length} 位（共 {infos.length} 位符合）
          </p>
        )}
      </div>
    </div>
  );
}

/* ---------------- Single-friend history chart ---------------- */

// Every interaction signal the dataset carries, as one stacked-bar
// category. `wallOther` is the unclassified remainder for datasets
// imported before wall activity was split into comments / reactions —
// shown honestly as its own category instead of being silently dropped
// or invented into the split.
interface HistoryCategory {
  key: string;
  label: string;
  color: string;
  value: (m: FriendMonth) => number;
}

const HISTORY_CATEGORIES: HistoryCategory[] = [
  { key: "msgReceived", label: "他傳給我的訊息", color: "#5b83d6", value: (m) => m.msgReceived },
  { key: "msgSent", label: "我傳給他的訊息", color: "#3aa79e", value: (m) => m.msgSent },
  { key: "likes", label: "他對我貼文的按讚／心情", color: "#dfa92e", value: (m) => m.likes },
  { key: "comments", label: "他對我貼文的留言", color: "#e0653a", value: (m) => m.comments },
  { key: "wallComments", label: "我去他牆上貼文的留言", color: "#6fae5a", value: (m) => m.wallComments ?? 0 },
  { key: "wallLikes", label: "我對他貼文的按讚／心情", color: "#d77fb8", value: (m) => m.wallLikes ?? 0 },
  { key: "groupMsg", label: "共同群組對話（他發言）", color: "#8d7fc4", value: (m) => m.groupMsg ?? 0 },
  { key: "tagged", label: "我在貼文標記他", color: "#4f9db8", value: (m) => m.tagged ?? 0 },
  {
    key: "wallOther",
    label: "牆上互動（舊匯入未分類）",
    color: "#b9c0cf",
    value: (m) => Math.max(0, m.wall - (m.wallComments ?? 0) - (m.wallLikes ?? 0)),
  },
];

function FriendHistoryChart({
  name,
  months,
  friendSinceMs,
  maxIdx,
}: {
  name: string;
  months: FriendMonth[];
  friendSinceMs: number | null;
  maxIdx: number;
}) {
  const [gran, setGran] = useState<"year" | "month">("year");
  const [selPeriodKey, setSelPeriodKey] = useState<string | null>(null);
  const chartScrollRef = useRef<HTMLDivElement | null>(null);

  const byIdx = useMemo(() => {
    const map = new Map<number, FriendMonth>();
    for (const m of months) map.set(monthIdxOf(m.year, m.month), m);
    return map;
  }, [months]);

  // The chart starts the month the friendship began (from the archive's
  // friends list). When the archive carried no friended date, it starts
  // at the first month with any recorded interaction — and says so.
  const startIdx = useMemo(() => {
    if (friendSinceMs !== null) return monthIdxOfMs(friendSinceMs);
    let first: number | null = null;
    for (const m of months) {
      const total =
        m.likes + m.comments + m.msgSent + m.msgReceived + m.wall +
        (m.groupMsg ?? 0) + (m.tagged ?? 0);
      if (total <= 0) continue;
      const idx = monthIdxOf(m.year, m.month);
      first = first === null ? idx : Math.min(first, idx);
    }
    return first ?? maxIdx;
  }, [friendSinceMs, months, maxIdx]);
  const endIdx = Math.max(startIdx, maxIdx);

  const periods = useMemo(() => {
    const out: { key: string; label: string; axis: string; values: number[]; total: number }[] = [];
    const blank = () => HISTORY_CATEGORIES.map(() => 0);
    if (gran === "year") {
      for (let y = Math.floor(startIdx / 12); y <= Math.floor(endIdx / 12); y++) {
        const values = blank();
        for (let mo = 1; mo <= 12; mo++) {
          const row = byIdx.get(y * 12 + (mo - 1));
          if (!row) continue;
          HISTORY_CATEGORIES.forEach((c, ci) => {
            values[ci] = (values[ci] ?? 0) + c.value(row);
          });
        }
        out.push({
          key: `y${y}`,
          label: `${y} 年`,
          axis: String(y),
          values,
          total: values.reduce((a, b) => a + b, 0),
        });
      }
    } else {
      for (let idx = startIdx; idx <= endIdx; idx++) {
        const row = byIdx.get(idx);
        const values = row
          ? HISTORY_CATEGORIES.map((c) => c.value(row))
          : blank();
        out.push({
          key: `m${idx}`,
          label: fmtMonth(idx),
          axis: idx % 12 === 0 ? String(Math.floor(idx / 12)) : "",
          values,
          total: values.reduce((a, b) => a + b, 0),
        });
      }
    }
    return out;
  }, [byIdx, gran, startIdx, endIdx]);

  // In month mode the strip is horizontally scrollable (a bar needs a
  // minimum width — with ~180 months, flex-shrinking the columns to
  // fit the card used to crush them to zero width and the chart
  // rendered blank). Start the scroll at the busiest month.
  useEffect(() => {
    if (gran !== "month") return;
    const el = chartScrollRef.current;
    if (!el || periods.length === 0) return;
    let peak = 0;
    periods.forEach((p, i) => {
      if (p.total > (periods[peak]?.total ?? 0)) peak = i;
    });
    const frac = (peak + 0.5) / periods.length;
    el.scrollLeft = Math.max(
      0,
      frac * el.scrollWidth - el.clientWidth / 2,
    );
  }, [gran, periods]);

  const catTotals = useMemo(
    () =>
      HISTORY_CATEGORIES.map((_, ci) =>
        periods.reduce((sum, p) => sum + (p.values[ci] ?? 0), 0),
      ),
    [periods],
  );
  const grandTotal = catTotals.reduce((a, b) => a + b, 0);
  const maxPeriod = Math.max(1, ...periods.map((p) => p.total));
  const sinceLabel =
    friendSinceMs !== null
      ? `自 ${Math.floor(startIdx / 12)} 年 ${startIdx % 12 + 1} 月成為朋友起`
      : "封存未提供成為朋友日期，自最早有互動紀錄的月份起";

  return (
    <div className="mt-5">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-bold">歷年互動頻率</h3>
        <div
          className="ml-auto flex rounded-md border border-[var(--border)] bg-white p-0.5"
          role="group"
          aria-label="長條圖粒度"
        >
          {(
            [
              ["year", "按年"],
              ["month", "按月"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={gran === key}
              aria-label={`長條圖${label}顯示`}
              className={`rounded-md px-2.5 py-0.5 text-xs font-medium ${
                gran === key
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "text-[var(--dim)]"
              }`}
              onClick={() => setGran(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        {sinceLabel}・期間總計 {grandTotal.toLocaleString()} 次
      </p>
      <div ref={chartScrollRef} className="mt-2 overflow-x-auto">
        <div
          className="min-w-full"
          style={
            periods.length > 40
              ? { width: periods.length * 4 }
              : undefined
          }
        >
          <div
            className="flex h-28 items-end gap-[1px]"
            role="img"
            aria-label={`${name} 歷年互動頻率堆疊長條圖（${gran === "year" ? "按年" : "按月"}）`}
          >
            {periods.map((p) => {
              const tip =
                `${p.label}：共 ${p.total} 次` +
                HISTORY_CATEGORIES.map((c, ci) =>
                  (p.values[ci] ?? 0) > 0
                    ? `\n${c.label} ${p.values[ci]}`
                    : "",
                ).join("");
              return (
                <button
                  key={p.key}
                  type="button"
                  title={tip}
                  aria-label={tip.replace(/\n/g, "，")}
                  onClick={() => setSelPeriodKey(p.key)}
                  className={`flex h-full min-h-0 min-w-0 flex-1 flex-col justify-end p-0 ${
                    selPeriodKey === p.key
                      ? "bg-[var(--surface)] outline outline-1 outline-[var(--accent)]"
                      : ""
                  }`}
                >
                  {HISTORY_CATEGORIES.map((c, ci) => {
                    const v = p.values[ci] ?? 0;
                    if (v <= 0) return null;
                    return (
                      <div
                        key={c.key}
                        className="w-full"
                        style={{
                          height: `${Math.max(1.5, (v / maxPeriod) * 100)}%`,
                          backgroundColor: c.color,
                        }}
                      />
                    );
                  })}
                  {p.total <= 0 && (
                    <div className="h-[2px] w-full shrink-0 bg-[var(--space-surface-alt)]" />
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex gap-[1px]" aria-hidden>
            {periods.map((p) => (
              <div
                key={`axis-${p.key}`}
                className="min-w-0 flex-1 truncate text-center text-[9px] tabular-nums text-[var(--dim)]"
              >
                {gran === "year" ? p.axis : p.axis || "\u00a0"}
              </div>
            ))}
          </div>
        </div>
      </div>
      {(() => {
        const sel = periods.find((p) => p.key === selPeriodKey);
        if (!sel) return null;
        const parts = HISTORY_CATEGORIES.filter(
          (_c, ci) => (sel.values[ci] ?? 0) > 0,
        ).map(
          (c) => `${c.label} ${sel.values[HISTORY_CATEGORIES.indexOf(c)] ?? 0}`,
        );
        return (
          <p className="mt-1.5 text-xs text-[var(--dim)]">
            {sel.label}：共 {sel.total} 次
            {parts.length > 0 ? `（${parts.join("・")}）` : ""}
          </p>
        );
      })()}
      <ul className="mt-2.5 grid grid-cols-1 gap-x-3 gap-y-1 min-[420px]:grid-cols-2">
        {HISTORY_CATEGORIES.map((c, ci) => {
          const total = catTotals[ci] ?? 0;
          // Categories the archive never produced for this friend are
          // shown as 無資料 — never silently dropped, never invented.
          if (total <= 0 && c.key === "wallOther") return null;
          return (
            <li
              key={c.key}
              className={`flex items-center gap-1.5 text-xs ${
                total <= 0 ? "text-[var(--dim)] opacity-60" : ""
              }`}
            >
              <span
                aria-hidden
                className="h-2.5 w-2.5 shrink-0 rounded-sm"
                style={{ backgroundColor: c.color }}
              />
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="shrink-0 tabular-nums">
                {total > 0 ? `${total.toLocaleString()} 次` : "無資料"}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------------- Friend detail ---------------- */


// Floating friend-detail card anchored beside the tapped bubble/node.
// Desktop: placed to the side of the anchor, flipped/clamped to stay
// inside the canvas container. Narrow containers: a bottom mini-card.
// Pan/zoom dismisses the selection (CanvasStage onGestureStart), so the
// tooltip never has to chase a moving node.
//
// The card is draggable by its top grip bar (mouse + touch) and
// remembers where the user left it (localStorage, both modes): the
// next friend opened appears at the same spot. Double-clicking the
// grip bar forgets the saved spot and returns to anchor placement.
const DETAIL_POS_KEY = "fb-detail-pos-v1";
interface DetailPos {
  left: number;
  top: number;
  cw: number;
  ch: number;
}
const DETAIL_SIZE_KEY = "fb-detail-size-v1";
interface DetailSize {
  w: number;
  h: number;
}
function loadDetailSize(): DetailSize | null {
  try {
    const raw = localStorage.getItem(DETAIL_SIZE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<DetailSize>;
    if (
      typeof s.w === "number" &&
      typeof s.h === "number" &&
      s.w >= 200 &&
      s.h >= 160 &&
      s.w <= 2400 &&
      s.h <= 2400
    ) {
      return { w: s.w, h: s.h };
    }
    return null;
  } catch {
    return null;
  }
}

function loadDetailPos(): DetailPos | null {
  try {
    const raw = localStorage.getItem(DETAIL_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<DetailPos>;
    if (
      typeof p.left === "number" &&
      typeof p.top === "number" &&
      typeof p.cw === "number" &&
      typeof p.ch === "number" &&
      p.cw > 0 &&
      p.ch > 0
    ) {
      return { left: p.left, top: p.top, cw: p.cw, ch: p.ch };
    }
    return null;
  } catch {
    return null;
  }
}

function DetailTooltip({
  anchor,
  children,
}: {
  anchor: { x: number; y: number; r: number };
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({
    left: 0,
    top: 0,
    visibility: "hidden",
  });
  const [userPos, setUserPos] = useState<DetailPos | null>(loadDetailPos);
  const [size, setSize] = useState<DetailSize | null>(loadDetailSize);
  const [effSize, setEffSize] = useState<DetailSize | null>(null);
  const resizeRef = useRef<{
    sx: number;
    sy: number;
    sw: number;
    sh: number;
  } | null>(null);
  const dragRef = useRef<{
    dx: number;
    dy: number;
    cw: number;
    ch: number;
  } | null>(null);

  // Resolve the saved position against the current container: scale by
  // the container-size ratio, then clamp fully inside; if it cannot fit
  // meaningfully, treat it as absent and use anchor placement.
  const resolveUserPos = useCallback(
    (el: HTMLDivElement, parent: HTMLElement): { left: number; top: number } | null => {
      if (!userPos) return null;
      const pw = parent.clientWidth;
      const ph = parent.clientHeight;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > pw - 16 || h > ph - 16) return null;
      const left = Math.max(
        8,
        Math.min((userPos.left * pw) / userPos.cw, pw - w - 8),
      );
      const top = Math.max(
        8,
        Math.min((userPos.top * ph) / userPos.ch, ph - h - 8),
      );
      return { left, top };
    },
    [userPos],
  );

  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    if (size) {
      const ew = Math.min(size.w, parent.clientWidth - 16);
      const eh = Math.min(size.h, parent.clientHeight - 16);
      setEffSize(ew >= 240 && eh >= 200 ? { w: ew, h: eh } : null);
    } else {
      setEffSize(null);
    }
    const saved = resolveUserPos(el, parent);
    if (saved) {
      setStyle({ left: saved.left, top: saved.top, visibility: "visible" });
      return;
    }
    const pw = parent.clientWidth;
    const ph = parent.clientHeight;
    if (pw < 560) {
      setStyle({ left: 8, right: 8, bottom: 8, maxHeight: "58%", visibility: "visible" });
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = anchor.x + anchor.r + 14;
    if (left + w > pw - 8) left = anchor.x - anchor.r - 14 - w;
    left = Math.max(8, Math.min(left, pw - w - 8));
    let top = anchor.y - h / 3;
    top = Math.max(8, Math.min(top, Math.max(8, ph - h - 8)));
    setStyle({ left, top, visibility: "visible" });
  }, [anchor, resolveUserPos, size]);

  const onGripDown = (e: React.PointerEvent) => {
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const prect = parent.getBoundingClientRect();
    dragRef.current = {
      dx: e.clientX - rect.left,
      dy: e.clientY - rect.top,
      cw: parent.clientWidth,
      ch: parent.clientHeight,
    };
    // Switch to explicit left/top positioning for the drag.
    setStyle({
      left: rect.left - prect.left,
      top: rect.top - prect.top,
      visibility: "visible",
    });
  };
  const onGripMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!d || !el || !parent) return;
    const prect = parent.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(
      0,
      Math.min(e.clientX - prect.left - d.dx, parent.clientWidth - w),
    );
    const top = Math.max(
      0,
      Math.min(e.clientY - prect.top - d.dy, parent.clientHeight - h),
    );
    setStyle({ left, top, visibility: "visible" });
  };
  const onGripUp = (_e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!d || !el || !parent) return;
    const prect = parent.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const pos: DetailPos = {
      left: rect.left - prect.left,
      top: rect.top - prect.top,
      cw: parent.clientWidth,
      ch: parent.clientHeight,
    };
    setUserPos(pos);
    try {
      localStorage.setItem(DETAIL_POS_KEY, JSON.stringify(pos));
    } catch {
      // Storage unavailable — the position just won't persist.
    }
  };
  const resetPos = () => {
    setUserPos(null);
    try {
      localStorage.removeItem(DETAIL_POS_KEY);
    } catch {
      // ignore
    }
  };

  const onResizeDown = (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    resizeRef.current = {
      sx: e.clientX,
      sy: e.clientY,
      sw: el.offsetWidth,
      sh: el.offsetHeight,
    };
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const d = resizeRef.current;
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!d || !el || !parent) return;
    const rect = el.getBoundingClientRect();
    const prect = parent.getBoundingClientRect();
    const left = rect.left - prect.left;
    const top = rect.top - prect.top;
    const w = Math.max(
      260,
      Math.min(d.sw + (e.clientX - d.sx), parent.clientWidth - left - 8),
    );
    const h = Math.max(
      220,
      Math.min(d.sh + (e.clientY - d.sy), parent.clientHeight - top - 8),
    );
    setSize({ w: Math.round(w), h: Math.round(h) });
  };
  const onResizeUp = () => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    setSize((cur) => {
      if (cur) {
        try {
          localStorage.setItem(DETAIL_SIZE_KEY, JSON.stringify(cur));
        } catch {
          // Storage unavailable — the size just won't persist.
        }
      }
      return cur;
    });
  };
  const narrow = (style as CSSProperties).right !== undefined;
  const mergedStyle: CSSProperties =
    effSize && !narrow
      ? { ...style, width: effSize.w, height: effSize.h, maxHeight: "none" }
      : style;

  return (
    <div
      ref={ref}
      style={mergedStyle}
      className="absolute z-20 flex max-h-[min(80%,660px)] w-[320px] max-w-[calc(100%-16px)] flex-col rounded-[var(--radius)] border border-[var(--border)] bg-white shadow-xl"
    >
      <div
        role="button"
        aria-label="拖曳移動明細卡片（雙擊回到預設位置）"
        title="拖曳移動 · 雙擊回到預設位置"
        className="sticky top-0 z-10 flex h-6 cursor-grab touch-none items-center justify-center rounded-t-[var(--radius)] bg-white active:cursor-grabbing"
        onPointerDown={onGripDown}
        onPointerMove={onGripMove}
        onPointerUp={onGripUp}
        onPointerCancel={onGripUp}
        onDoubleClick={resetPos}
      >
        <span aria-hidden className="flex gap-1">
          {[0, 1, 2].map((i) => (
            <span key={i} className="h-1 w-1 rounded-full bg-[var(--dim)]" />
          ))}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      {!narrow && (
        <div
          role="button"
          aria-label="拖曳調整明細卡片大小"
          title="拖曳調整大小"
          className="absolute right-0 bottom-0 z-10 flex h-6 w-6 cursor-nwse-resize touch-none items-end justify-end p-1"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeUp}
          onPointerCancel={onResizeUp}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path
              d="M9 1 L1 9 M9 5.5 L5.5 9"
              stroke="#98a2bd"
              strokeWidth="1.4"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </div>
      )}
    </div>
  );
}

function FriendDetail({
  name,
  months,
  profileUrl,
  friendSinceMs,
  maxIdx,
  isDemo,
  weights,
  scored,
  rank,
  edges,
  mutualCount,
  community,
  communityLabel,
  communitySize,
  membership,
  autoKeyValue,
  circleOptions,
  keyLabel,
  autoLabel,
  onSetPrimary,
  onAddSecondary,
  onRemoveSecondary,
  onSelect,
  onClose,
  variant = "card",
  hideClose = false,
}: {
  variant?: "card" | "tooltip" | "inline";
  hideClose?: boolean;
  name: string;
  months: FriendMonth[];
  profileUrl: string | null;
  friendSinceMs: number | null;
  maxIdx: number;
  isDemo: boolean;
  communityLabel: string;
  membership: { primary: CircleKey; secondary: CircleKey[] };
  autoKeyValue: CircleKey;
  circleOptions: { key: CircleKey; label: string }[];
  keyLabel: (key: CircleKey) => string;
  autoLabel: string;
  onSetPrimary: (key: CircleKey | null) => void;
  onAddSecondary: (key: CircleKey) => void;
  onRemoveSecondary: (key: CircleKey) => void;
  weights: Weights;
  scored: ScoredFriend;
  rank: number;
  edges: Dataset["edges"];
  mutualCount: number;
  community: number;
  communitySize: number;
  onSelect: (name: string) => void;
  onClose: () => void;
}) {
  const [histOpen, setHistOpen] = useState(false);
  const linked = edges
    .filter((e) => e.a === name || e.b === name)
    .map((e) => ({ other: e.a === name ? e.b : e.a, weight: e.weight }))
    .sort((x, y) => y.weight - x.weight || x.other.localeCompare(y.other, "zh-Hant"));
  const rows: { label: string; value: number; weight: number }[] = [
    { label: "留言", value: scored.comments, weight: weights.comments },
    { label: "訊息（他→我）", value: scored.msgReceived, weight: weights.messages },
    { label: "訊息（我→他）", value: scored.msgSent, weight: weights.messages },
    { label: "按讚／心情", value: scored.likes, weight: weights.likes },
    { label: "我主動互動", value: scored.wall, weight: weights.wall },
  ];
  const maxRow = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div
      className={
        variant === "tooltip"
          ? "p-4 pt-1"
          : variant === "inline"
            ? "bg-white p-4 sm:p-5"
            : "rounded-[var(--radius)] border border-[var(--border)] bg-white p-4"
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Avatar name={name} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate font-display text-xl font-bold">{name}</h2>
              {profileUrl ? (
                <a
                  href={profileUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 text-sm font-medium text-[var(--accent)] underline-offset-2 hover:underline"
                >
                  個人頁
                </a>
              ) : (
                <span className="shrink-0 text-xs text-[var(--dim)]">無個人頁</span>
              )}
            </div>
            <p className="text-sm tabular-nums text-[var(--dim)]">
              第 {rank} 名 · {Math.round(scored.score).toLocaleString()} 分
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm tabular-nums text-[var(--dim)]">
              <span
                aria-hidden
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: communityColor(community) }}
              />
              {communityLabel}（{communitySize} 人）
              {" · "}共同朋友 {mutualCount} 位
            </p>
            <div className="mt-1.5 flex items-center gap-2 text-sm">
              <label htmlFor="fd-circle" className="shrink-0 text-[var(--dim)]">
                主圈子
              </label>
              <select
                id="fd-circle"
                value={membership.primary}
                onChange={(e) => onSetPrimary(e.target.value)}
                className="min-w-0 max-w-[240px] flex-1 rounded-md border border-[var(--border)] bg-white px-3 py-1 text-sm hover:border-[var(--dim)]/50"
              >
                <option value={autoKeyValue}>自動分群（{autoLabel}）</option>
                {circleOptions
                  .filter((o) => o.key !== autoKeyValue)
                  .map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
              </select>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
              <span className="shrink-0 text-[var(--dim)]">附加圈子</span>
              {membership.secondary.map((k) => (
                <span
                  key={k}
                  className="flex items-center gap-1 rounded-md bg-[var(--surface)] py-0.5 pl-2.5 pr-1.5 text-xs"
                >
                  {keyLabel(k)}
                  <button
                    type="button"
                    className="btn-ghost min-h-6 px-1.5 py-0.5 text-[11px]"
                    onClick={() => onSetPrimary(k)}
                  >
                    設為主
                  </button>
                  <button
                    type="button"
                    aria-label={`把 ${name} 移出附加圈子 ${keyLabel(k)}`}
                    className="min-h-6 rounded-md px-1 text-[var(--dim)] hover:text-[var(--accent)]"
                    onClick={() => onRemoveSecondary(k)}
                  >
                    ✕
                  </button>
                </span>
              ))}
              <select
                aria-label={`把 ${name} 加入附加圈子`}
                value=""
                onChange={(e) => {
                  if (e.target.value) onAddSecondary(e.target.value);
                }}
                className="min-w-0 max-w-[150px] flex-1 rounded-md border border-[var(--border)] bg-white px-2.5 py-1 text-xs hover:border-[var(--dim)]/50"
              >
                <option value="">＋加入…</option>
                {circleOptions
                  .filter(
                    (o) =>
                      o.key !== membership.primary &&
                      !membership.secondary.includes(o.key),
                  )
                  .map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
              </select>
            </div>
          </div>
        </div>
        {!hideClose && (
          <button
            type="button"
            aria-label="關閉朋友明細"
            className="btn-icon"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        )}
      </div>

      <div className="mt-4 space-y-2.5">
        {rows.map((r) => (
          <div key={r.label}>
            <div className="flex justify-between text-sm">
              <span>{r.label}</span>
              <span className="tabular-nums text-[var(--dim)]">
                {r.value.toLocaleString()} 次 ×{r.weight}
              </span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--space-surface-alt)]">
              <div
                className="h-full rounded-full bg-[var(--gold)]"
                style={{ width: `${Math.max(2, (r.value / maxRow) * 100)}%` }}
              />
            </div>
          </div>
        ))}
      </div>

      {variant === "tooltip" && !histOpen ? (
        <button
          type="button"
          onClick={() => setHistOpen(true)}
          className="btn-ghost mt-5 w-full justify-between rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2 text-left text-sm font-bold"
        >
          歷年互動長條圖（展開）
        </button>
      ) : (
        <FriendHistoryChart
          name={name}
          months={months}
          friendSinceMs={friendSinceMs}
          maxIdx={maxIdx}
        />
      )}

      {variant !== "tooltip" && linked.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-bold">共同朋友（{linked.length} 位）</h3>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            近一個月和這位留在同一篇貼文的人，不是 Facebook 官方共同朋友。旁邊的數字是一起出現的貼文數。
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {linked.map((l) => (
              <button
                key={l.other}
                type="button"
                className="btn-ghost max-w-full py-1 pl-1.5 pr-3 text-sm font-normal"
                onClick={() => onSelect(l.other)}
              >
                <Avatar name={l.other} size={20} />
                {l.other}
                <span className="text-xs text-[var(--dim)]">×{l.weight}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
