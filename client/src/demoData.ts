// 示範資料（假資料）：純前端產生的虛構朋友互動統計，只用來展示介面。
//
// 使用者明確要求「先用假資料做好 UI 給我看」。這組資料在瀏覽器裡以固定
// 種子 deterministic 產生，從不送進伺服器、不寫入資料庫；真實封存匯入後
// 使用者切到「我的資料」看到的就是真實紀錄，兩者完全分開。

import type { api, ApiResponse } from "./api";

type Dataset = ApiResponse<typeof api, "getDataset">;
type MonthCounts = Dataset["friends"][number]["months"][number];
type Edge = Dataset["edges"][number];

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Channel mix: [likes, comments, messages, wall] fractions of a year's total.
const MIX = {
  social: [0.34, 0.3, 0.2, 0.16], // 貼文互動為主
  chatty: [0.16, 0.22, 0.46, 0.16], // 訊息往來為主
  family: [0.22, 0.26, 0.4, 0.12],
  work: [0.2, 0.28, 0.38, 0.14],
} as const;

interface FriendSpec {
  name: string;
  cluster: number;
  peak: number; // 互動最熱絡的年份
  vol: number; // 高峰年總互動次數
  decay: number; // 離高峰每遠一年剩下的比例（越小淡出越快）
  mix: readonly number[];
  msgReceivedShare: number; // 訊息中「他傳給我」的比例
  comeback?: number; // 隔多年後再度熱絡的年份
  winHalf?: number; // 只產生 peak ± winHalf 年的月份（壓力測試用稀疏儲存）
}

const SPECS: FriendSpec[] = [
  // 0 · 大學同學圈：2013–2017 最熱，之後多數漸漸淡出
  { name: "陳柏宇", cluster: 0, peak: 2014, vol: 430, decay: 0.78, mix: MIX.social, msgReceivedShare: 0.52 },
  { name: "林子涵", cluster: 0, peak: 2015, vol: 390, decay: 0.8, mix: MIX.social, msgReceivedShare: 0.55 },
  { name: "王大明", cluster: 0, peak: 2013, vol: 300, decay: 0.66, mix: MIX.chatty, msgReceivedShare: 0.48 },
  { name: "張雅婷", cluster: 0, peak: 2016, vol: 350, decay: 0.82, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "李承翰", cluster: 0, peak: 2014, vol: 260, decay: 0.74, mix: MIX.chatty, msgReceivedShare: 0.46 },
  { name: "黃思妤", cluster: 0, peak: 2015, vol: 245, decay: 0.77, mix: MIX.social, msgReceivedShare: 0.57 },
  { name: "劉冠廷", cluster: 0, peak: 2013, vol: 215, decay: 0.64, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "吳佳穎", cluster: 0, peak: 2017, vol: 235, decay: 0.8, mix: MIX.social, msgReceivedShare: 0.53, comeback: 2023 },
  // 1 · 第一份工作的同事：2016–2020
  { name: "周志豪", cluster: 1, peak: 2018, vol: 410, decay: 0.79, mix: MIX.work, msgReceivedShare: 0.49 },
  { name: "鄭凱文", cluster: 1, peak: 2019, vol: 335, decay: 0.78, mix: MIX.work, msgReceivedShare: 0.51 },
  { name: "蔡宜蓁", cluster: 1, peak: 2017, vol: 285, decay: 0.76, mix: MIX.work, msgReceivedShare: 0.54 },
  { name: "許文彬", cluster: 1, peak: 2018, vol: 240, decay: 0.75, mix: MIX.chatty, msgReceivedShare: 0.47 },
  { name: "謝孟哲", cluster: 1, peak: 2020, vol: 265, decay: 0.8, mix: MIX.work, msgReceivedShare: 0.5 },
  { name: "楊淑芬", cluster: 1, peak: 2016, vol: 195, decay: 0.72, mix: MIX.work, msgReceivedShare: 0.56 },
  // 2 · 家人親戚：全期穩定
  { name: "林美玉", cluster: 2, peak: 2020, vol: 205, decay: 0.9, mix: MIX.family, msgReceivedShare: 0.58 },
  { name: "陳建宏", cluster: 2, peak: 2019, vol: 165, decay: 0.88, mix: MIX.family, msgReceivedShare: 0.45 },
  { name: "陳婷婷", cluster: 2, peak: 2023, vol: 225, decay: 0.84, mix: MIX.chatty, msgReceivedShare: 0.52 },
  { name: "王秀英", cluster: 2, peak: 2018, vol: 145, decay: 0.87, mix: MIX.family, msgReceivedShare: 0.6 },
  // 3 · 寫作與社群圈：2020 後快速升溫
  { name: "沈若彤", cluster: 3, peak: 2025, vol: 520, decay: 0.8, mix: MIX.social, msgReceivedShare: 0.53 },
  { name: "方亦謙", cluster: 3, peak: 2024, vol: 435, decay: 0.79, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "唐語安", cluster: 3, peak: 2026, vol: 465, decay: 0.82, mix: MIX.social, msgReceivedShare: 0.55 },
  { name: "宋佳蓉", cluster: 3, peak: 2023, vol: 305, decay: 0.8, mix: MIX.chatty, msgReceivedShare: 0.51 },
  { name: "顧維哲", cluster: 3, peak: 2025, vol: 285, decay: 0.81, mix: MIX.social, msgReceivedShare: 0.48 },
  { name: "白曉晴", cluster: 3, peak: 2024, vol: 245, decay: 0.8, mix: MIX.social, msgReceivedShare: 0.56 },
  // 4 · 創業接案圈：2022 後升溫，近兩年最熱
  { name: "高志遠", cluster: 4, peak: 2026, vol: 565, decay: 0.83, mix: MIX.work, msgReceivedShare: 0.5 },
  { name: "羅文心", cluster: 4, peak: 2025, vol: 475, decay: 0.82, mix: MIX.work, msgReceivedShare: 0.52 },
  { name: "彭子維", cluster: 4, peak: 2024, vol: 355, decay: 0.8, mix: MIX.chatty, msgReceivedShare: 0.47 },
  { name: "江承恩", cluster: 4, peak: 2026, vol: 395, decay: 0.84, mix: MIX.work, msgReceivedShare: 0.49 },
  { name: "曾雅筑", cluster: 4, peak: 2023, vol: 265, decay: 0.79, mix: MIX.work, msgReceivedShare: 0.54 },
  { name: "馮紹倫", cluster: 4, peak: 2025, vol: 315, decay: 0.81, mix: MIX.chatty, msgReceivedShare: 0.5 },
  // 5 · 球友與興趣圈：2017–2022
  { name: "何俊傑", cluster: 5, peak: 2019, vol: 325, decay: 0.77, mix: MIX.chatty, msgReceivedShare: 0.5 },
  { name: "洪嘉良", cluster: 5, peak: 2018, vol: 275, decay: 0.75, mix: MIX.social, msgReceivedShare: 0.48 },
  { name: "余承澤", cluster: 5, peak: 2021, vol: 235, decay: 0.79, mix: MIX.chatty, msgReceivedShare: 0.52 },
  { name: "潘彥廷", cluster: 5, peak: 2017, vol: 205, decay: 0.7, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "簡佑任", cluster: 5, peak: 2020, vol: 185, decay: 0.78, mix: MIX.chatty, msgReceivedShare: 0.46 },
  // 6 · 其他老朋友與零星往來：世代交替、起伏不定
  { name: "郭子豪", cluster: 6, peak: 2012, vol: 265, decay: 0.62, mix: MIX.chatty, msgReceivedShare: 0.5 },
  { name: "蘇郁庭", cluster: 6, peak: 2013, vol: 185, decay: 0.68, mix: MIX.social, msgReceivedShare: 0.54 },
  { name: "馬維廷", cluster: 6, peak: 2015, vol: 155, decay: 0.72, mix: MIX.work, msgReceivedShare: 0.49, comeback: 2024 },
  { name: "丁筱嵐", cluster: 6, peak: 2022, vol: 175, decay: 0.8, mix: MIX.social, msgReceivedShare: 0.55 },
  { name: "施博文", cluster: 6, peak: 2015, vol: 150, decay: 0.7, mix: MIX.social, msgReceivedShare: 0.47 },
  { name: "田欣怡", cluster: 6, peak: 2024, vol: 195, decay: 0.82, mix: MIX.social, msgReceivedShare: 0.53 },
  { name: "孔令傑", cluster: 6, peak: 2016, vol: 135, decay: 0.73, mix: MIX.work, msgReceivedShare: 0.5 },
  { name: "石安妮", cluster: 6, peak: 2025, vol: 215, decay: 0.83, mix: MIX.social, msgReceivedShare: 0.56 },
  { name: "游宗翰", cluster: 6, peak: 2019, vol: 145, decay: 0.76, mix: MIX.chatty, msgReceivedShare: 0.48 },
  { name: "賴品妍", cluster: 6, peak: 2026, vol: 265, decay: 0.84, mix: MIX.social, msgReceivedShare: 0.54 },
  { name: "鍾承祐", cluster: 6, peak: 2018, vol: 125, decay: 0.74, mix: MIX.work, msgReceivedShare: 0.5 },
  { name: "葉芷菱", cluster: 6, peak: 2021, vol: 165, decay: 0.79, mix: MIX.social, msgReceivedShare: 0.52 },
  { name: "溫子謙", cluster: 6, peak: 2014, vol: 120, decay: 0.69, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "邱奕翔", cluster: 6, peak: 2025, vol: 205, decay: 0.82, mix: MIX.chatty, msgReceivedShare: 0.49 },
  { name: "莫允誠", cluster: 6, peak: 2017, vol: 115, decay: 0.73, mix: MIX.work, msgReceivedShare: 0.51 },
  { name: "藍心妤", cluster: 6, peak: 2023, vol: 155, decay: 0.81, mix: MIX.social, msgReceivedShare: 0.55 },
  { name: "韓柏辰", cluster: 6, peak: 2020, vol: 135, decay: 0.77, mix: MIX.chatty, msgReceivedShare: 0.47 },
  // 「被忽略的重要朋友」原型：昔日熱絡今淡出、圈子核心、常主動卻少被回應
  { name: "江文博", cluster: 0, peak: 2013, vol: 520, decay: 0.55, mix: MIX.chatty, msgReceivedShare: 0.5 },
  { name: "潘思齊", cluster: 7, peak: 2012, vol: 460, decay: 0.58, mix: MIX.social, msgReceivedShare: 0.52 },
  { name: "顧承澤", cluster: 3, peak: 2017, vol: 300, decay: 0.72, mix: MIX.social, msgReceivedShare: 0.5 },
  { name: "羅曉芬", cluster: 10, peak: 2024, vol: 380, decay: 0.86, mix: [0.3, 0.42, 0.24, 0.04], msgReceivedShare: 0.6 },
  { name: "田嘉偉", cluster: 6, peak: 2023, vol: 340, decay: 0.86, mix: [0.12, 0.18, 0.64, 0.06], msgReceivedShare: 0.68 },
  { name: "連婉婷", cluster: 6, peak: 2018, vol: 260, decay: 0.74, mix: MIX.social, msgReceivedShare: 0.53 },
];

/* ---- 擴充至 1000 人：948 位程序產生的虛構朋友 ----
   姓名由常見姓氏 × 名字字庫組合（固定種子、保證不重複），群聚沿用
   原 7 圈再加高中同學、研究所、第二份工作、興趣社團、線上課程、
   鄰居、旅伴共 14 圈；互動量成長尾分布（多數人往來不多，少數熱絡），
   與上方 52 位手寫朋友合計正好 1000 位。產生在載入時一次完成，
   名字與參數都由固定種子決定，每次開啟結果相同。 */

const SURNAMES = [
  "陳", "林", "黃", "張", "李", "王", "吳", "劉", "蔡", "楊", "許", "鄭",
  "謝", "郭", "洪", "曾", "邱", "廖", "賴", "徐", "周", "葉", "蘇", "莊",
  "呂", "江", "何", "蕭", "羅", "高", "潘", "簡", "朱", "鍾", "彭", "游",
  "詹", "胡", "施", "沈", "余", "盧", "梁", "趙", "顏", "柯", "翁", "魏",
  "孫", "戴", "范", "方", "宋", "鄧", "杜", "傅", "侯", "曹", "薛", "丁",
  "卓", "馬", "董", "唐", "田", "石", "孔", "莫", "藍", "韓", "溫", "邱",
];
const GIVEN_FIRST = [
  "柏", "子", "雅", "承", "思", "佳", "冠", "志", "凱", "宜", "孟", "淑",
  "美", "建", "婷", "秀", "若", "亦", "語", "維", "曉", "文", "俊", "嘉",
  "彥", "佑", "宗", "品", "芷", "奕", "允", "心", "令", "安", "郁", "博",
  "欣", "宗", "家", "佩", "俊", "偉", "婉", "庭", "柏", "儀", "明", "怡",
  "哲", "嘉", "育", "紹", "翰", "庭", "昱", "睿", "宥", "宣", "沛", "書",
];
const GIVEN_SECOND = [
  "宇", "涵", "明", "婷", "翰", "妤", "廷", "穎", "豪", "蓁", "彬", "哲",
  "芬", "玉", "宏", "英", "彤", "謙", "安", "蓉", "晴", "遠", "心", "維",
  "恩", "筑", "倫", "傑", "良", "澤", "任", "豪", "庭", "嵐", "文", "怡",
  "妮", "翰", "妍", "祐", "菱", "謙", "翔", "誠", "妤", "辰", "瑋", "萱",
  "霖", "蓉", "齊", "衡", "寬", "儀", "蓁", "均", "霆", "璇", "彤", "丞",
];

interface ClusterProfile {
  peakMin: number;
  peakMax: number;
  decayMin: number;
  decayMax: number;
  mixes: readonly (readonly number[])[];
  volScale: number;
}

const CLUSTER_PROFILES: Record<number, ClusterProfile> = {
  0: { peakMin: 2013, peakMax: 2017, decayMin: 0.68, decayMax: 0.84, mixes: [MIX.social, MIX.chatty], volScale: 1 },
  1: { peakMin: 2016, peakMax: 2020, decayMin: 0.7, decayMax: 0.84, mixes: [MIX.work, MIX.chatty], volScale: 1 },
  2: { peakMin: 2016, peakMax: 2024, decayMin: 0.86, decayMax: 0.94, mixes: [MIX.family, MIX.chatty], volScale: 0.8 },
  3: { peakMin: 2021, peakMax: 2026, decayMin: 0.74, decayMax: 0.86, mixes: [MIX.social, MIX.chatty], volScale: 1.1 },
  4: { peakMin: 2022, peakMax: 2026, decayMin: 0.76, decayMax: 0.88, mixes: [MIX.work, MIX.chatty], volScale: 1.1 },
  5: { peakMin: 2017, peakMax: 2022, decayMin: 0.7, decayMax: 0.84, mixes: [MIX.chatty, MIX.social], volScale: 0.9 },
  6: { peakMin: 2012, peakMax: 2026, decayMin: 0.64, decayMax: 0.84, mixes: [MIX.social, MIX.work, MIX.chatty], volScale: 0.8 },
  7: { peakMin: 2012, peakMax: 2015, decayMin: 0.58, decayMax: 0.74, mixes: [MIX.social, MIX.chatty], volScale: 0.9 },
  8: { peakMin: 2015, peakMax: 2018, decayMin: 0.68, decayMax: 0.82, mixes: [MIX.social, MIX.work], volScale: 0.9 },
  9: { peakMin: 2020, peakMax: 2024, decayMin: 0.72, decayMax: 0.86, mixes: [MIX.work, MIX.chatty], volScale: 1 },
  10: { peakMin: 2019, peakMax: 2025, decayMin: 0.72, decayMax: 0.86, mixes: [MIX.social, MIX.chatty], volScale: 0.9 },
  11: { peakMin: 2021, peakMax: 2026, decayMin: 0.74, decayMax: 0.86, mixes: [MIX.social, MIX.work], volScale: 0.95 },
  12: { peakMin: 2018, peakMax: 2026, decayMin: 0.84, decayMax: 0.93, mixes: [MIX.family, MIX.chatty], volScale: 0.55 },
  13: { peakMin: 2013, peakMax: 2025, decayMin: 0.6, decayMax: 0.78, mixes: [MIX.social, MIX.chatty], volScale: 0.7 },
};

// Generated friends per cluster (authored counts add on top).
const GEN_CLUSTER_SIZES: [number, number][] = [
  [0, 82], [1, 74], [2, 52], [3, 104], [4, 106], [5, 64], [6, 78],
  [7, 56], [8, 54], [9, 76], [10, 74], [11, 62], [12, 32], [13, 28],
]; // 合計 942（＋手寫 58 位 = 1000）

function generateSpecs(): FriendSpec[] {
  const rng = mulberry32(20261212);
  const used = new Set(SPECS.map((s) => s.name));
  const pick = (arr: readonly string[]) =>
    arr[Math.floor(rng() * arr.length)] ?? "";
  const makeName = (): string => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const surname = pick(SURNAMES);
      const name =
        rng() < 0.14
          ? surname + pick(GIVEN_SECOND)
          : surname + pick(GIVEN_FIRST) + pick(GIVEN_SECOND);
      if (!used.has(name)) {
        used.add(name);
        return name;
      }
    }
    // Extremely unlikely fallback: append a rarely used second character.
    const name = pick(SURNAMES) + pick(GIVEN_FIRST) + pick(GIVEN_SECOND) + pick(GIVEN_SECOND);
    used.add(name);
    return name;
  };
  const out: FriendSpec[] = [];
  for (const [cluster, count] of GEN_CLUSTER_SIZES) {
    const profile = CLUSTER_PROFILES[cluster];
    if (!profile) continue;
    for (let i = 0; i < count; i++) {
      const peak =
        profile.peakMin +
        Math.floor(rng() * (profile.peakMax - profile.peakMin + 1));
      // Long tail: most generated friends are light contacts, a few are close.
      const vol = Math.round(
        profile.volScale * (26 + Math.pow(rng(), 2.1) * 330),
      );
      const spec: FriendSpec = {
        name: makeName(),
        cluster,
        peak,
        vol,
        decay:
          profile.decayMin + rng() * (profile.decayMax - profile.decayMin),
        mix:
          profile.mixes[Math.floor(rng() * profile.mixes.length)] ??
          MIX.social,
        msgReceivedShare: 0.42 + rng() * 0.18,
      };
      const comebackChance = cluster === 13 ? 0.55 : 0.1;
      if (rng() < comebackChance) {
        const cb = peak + 5 + Math.floor(rng() * 6);
        if (cb <= 2026) spec.comeback = cb;
      }
      out.push(spec);
    }
  }
  return out;
}

const ALL_SPECS: FriendSpec[] = [...SPECS, ...generateSpecs()];

// 名稱 → 群聚編號，供 UI 依群聚上色產生首字頭像。
export const DEMO_CLUSTERS: Record<string, number> = Object.fromEntries(
  ALL_SPECS.map((s) => [s.name, s.cluster]),
);

const YEAR_MIN = 2012;
const YEAR_MAX = 2026;

// Split an integer count across months proportionally to weights,
// preserving the total exactly (largest-remainder rounding).
function splitCount(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map((v) => Math.floor(v));
  let rem = total - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (rem <= 0) break;
    const cur = out[i];
    if (cur !== undefined) {
      out[i] = cur + 1;
      rem--;
    }
  }
  return out;
}

// Month-row interning for the stress datasets: tens of thousands of
// friends produce mostly small-count rows, and identical rows share one
// object instead of allocating millions of copies.
const monthRowCache = new Map<string, MonthCounts>();
function internMonth(row: MonthCounts): MonthCounts {
  const key = `${row.year},${row.month},${row.likes},${row.comments},${row.msgSent},${row.msgReceived},${row.wall},${row.wallComments ?? 0},${row.wallLikes ?? 0},${row.groupMsg ?? 0},${row.tagged ?? 0}`;
  const hit = monthRowCache.get(key);
  if (hit) return hit;
  monthRowCache.set(key, row);
  return row;
}

// A realistic friendship arc, derived deterministically from the
// friend's name so every consumer (month generation, post responder
// sampling) agrees: nothing before the start year (we weren't friends
// yet), a rise toward the peak, then a decay tail that ENDS — the old
// generator let the exponential tail run 2012→2026 for everyone with
// no zero months, so even the very first month showed hundreds of
// "active" friends who, by their own peak years, hadn't met the owner
// yet or had long faded out.
function friendWindow(spec: FriendSpec): { start: number; end: number } {
  let h = 2166136261;
  for (let i = 0; i < spec.name.length; i++) {
    h = Math.imul(h ^ spec.name.charCodeAt(i), 16777619);
  }
  const rng = mulberry32(Math.abs(h));
  const leadIn = 2 + Math.floor(rng() * 4); // friends arrive 2–5 yrs before their peak
  const start = Math.max(YEAR_MIN, spec.peak - leadIn);
  const d = Math.min(0.95, Math.max(0.3, spec.decay));
  const tail = Math.ceil(Math.log(0.05) / Math.log(d));
  let end = Math.min(YEAR_MAX, spec.peak + Math.max(2, tail));
  if (spec.comeback !== undefined) {
    end = Math.max(end, Math.min(YEAR_MAX, spec.comeback + 2));
  }
  return { start, end };
}

function buildMonths(spec: FriendSpec, seed: number, intern = false): MonthCounts[] {
  const rng = mulberry32(seed);
  // Per-friend shares for the extra signals: group-thread messages (a
  // slice of his message volume) and post tags (rare). Drawn once so a
  // friend's character stays consistent across the years.
  const groupFrac = rng() * 0.16;
  const tagFrac = rng() * 0.035;
  const months: MonthCounts[] = [];
  const win = friendWindow(spec);
  const yFrom = Math.max(
    spec.winHalf !== undefined ? Math.max(YEAR_MIN, spec.peak - spec.winHalf) : YEAR_MIN,
    win.start,
  );
  const yTo = Math.min(
    spec.winHalf !== undefined ? Math.min(YEAR_MAX, spec.peak + spec.winHalf) : YEAR_MAX,
    win.end,
  );
  // In the start year the friendship begins mid-year: earlier months
  // stay empty.
  const startMonth = yFrom === win.start ? 1 + Math.floor(rng() * 9) : 1;
  for (let y = yFrom; y <= yTo; y++) {
    let intensity = Math.pow(spec.decay, Math.abs(y - spec.peak));
    if (spec.comeback !== undefined) {
      intensity += 0.55 * Math.pow(0.7, Math.abs(y - spec.comeback));
    }
    intensity = Math.min(1.1, intensity);
    const total = spec.vol * intensity * (0.72 + rng() * 0.6);
    if (total < 3) continue;
    // Slight per-year jitter on the channel mix, then normalize.
    const jittered = spec.mix.map((m) => m * (0.8 + rng() * 0.45));
    const sum = jittered.reduce((a, b) => a + b, 0);
    const [likesF = 0, commentsF = 0, msgF = 0, wallF = 0] = jittered.map(
      (m) => m / sum,
    );
    const messages = Math.round(total * msgF);
    const msgReceived = Math.round(messages * spec.msgReceivedShare);
    const wallTotal = Math.round(total * wallF);
    // My wall activity splits into comments I left and reactions I gave.
    const wallComments = Math.round(wallTotal * (0.5 + rng() * 0.25));
    const channels = {
      likes: Math.round(total * likesF),
      comments: Math.round(total * commentsF),
      msgSent: messages - msgReceived,
      msgReceived,
      wall: wallTotal,
      wallComments,
      wallLikes: wallTotal - wallComments,
      groupMsg: Math.round(msgReceived * groupFrac * (0.7 + rng() * 0.6)),
      tagged: Math.round(total * tagFrac * (0.6 + rng() * 0.8)),
    };
    // One shared monthly weight profile per year, so channels rise and
    // fall together like a real relationship's active months. Real
    // friendships have quiet months: the colder the year, the more
    // months are simply zero (hot years ~10% quiet, cold years ~45%),
    // and months before the friended month in the start year are
    // always zero.
    const pZero = 0.45 - 0.35 * Math.min(1, intensity);
    const weights = Array.from({ length: 12 }, (_, m) => {
      if (y === win.start && m + 1 < startMonth) return 0;
      return rng() < pZero ? 0 : 0.4 + rng() * 1.2;
    });
    const split = {
      likes: splitCount(channels.likes, weights),
      comments: splitCount(channels.comments, weights),
      msgSent: splitCount(channels.msgSent, weights),
      msgReceived: splitCount(channels.msgReceived, weights),
      wall: splitCount(channels.wall, weights),
      groupMsg: splitCount(channels.groupMsg, weights),
      tagged: splitCount(channels.tagged, weights),
    };
    // The wall split is derived FROM each month's wall total (not split
    // independently), so wallComments + wallLikes === wall every month
    // and no phantom "unclassified" remainder appears.
    const wcShare =
      channels.wall > 0 ? channels.wallComments / channels.wall : 0;
    for (let m = 0; m < 12; m++) {
      const wallM = split.wall[m] ?? 0;
      const wallCommentsM = Math.round(wallM * wcShare);
      const row: MonthCounts = {
        year: y,
        month: m + 1,
        likes: split.likes[m] ?? 0,
        comments: split.comments[m] ?? 0,
        msgSent: split.msgSent[m] ?? 0,
        msgReceived: split.msgReceived[m] ?? 0,
        wall: wallM,
        wallComments: wallCommentsM,
        wallLikes: wallM - wallCommentsM,
        groupMsg: split.groupMsg[m] ?? 0,
        tagged: split.tagged[m] ?? 0,
      };
      if (
        row.likes + row.comments + row.msgSent + row.msgReceived + row.wall +
          (row.groupMsg ?? 0) + (row.tagged ?? 0) >
        0
      ) {
        months.push(intern ? internMonth(row) : row);
      }
    }
  }
  return months;
}

function buildEdges(): Edge[] {
  const rng = mulberry32(987654321);
  const byKey = new Map<string, Edge>();
  const add = (a: string, b: string, weight: number) => {
    if (a === b || weight < 1) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}`;
    const existing = byKey.get(key);
    if (existing) existing.weight += weight;
    else byKey.set(key, { a: x, b: y, weight });
  };
  // Within-cluster links: near neighbours in the roster plus a random
  // partner or two, weighted by how much their active eras overlap.
  // Kept sparse (~3 links per friend) so 1000 friends stay ~3000 edges.
  const clusters = new Map<number, FriendSpec[]>();
  for (const s of ALL_SPECS) {
    const list = clusters.get(s.cluster) ?? [];
    list.push(s);
    clusters.set(s.cluster, list);
  }
  for (const members of clusters.values()) {
    for (let i = 0; i < members.length; i++) {
      const a = members[i];
      if (!a) continue;
      const linkTo = (b: FriendSpec | undefined, base: number) => {
        if (!b || b === a) return;
        const overlap = Math.max(0.25, 1 - Math.abs(a.peak - b.peak) / 12);
        add(a.name, b.name, Math.round(base * overlap));
      };
      linkTo(members[i + 1], 6 + rng() * 26);
      if (rng() < 0.85) linkTo(members[i + 2], 5 + rng() * 22);
      if (rng() < 0.4) linkTo(members[i + 3], 4 + rng() * 16);
      if (rng() < 0.55) {
        linkTo(
          members[Math.floor(rng() * members.length)],
          4 + rng() * 18,
        );
      }
    }
  }
  // Cross-cluster bridges (people who connect two circles): the authored
  // ones plus random pairs between different clusters.
  const bridges: [string, string, number][] = [
    ["陳柏宇", "周志豪", 14],
    ["林子涵", "唐語安", 18],
    ["張雅婷", "羅文心", 12],
    ["沈若彤", "高志遠", 22],
    ["何俊傑", "江承恩", 10],
    ["陳婷婷", "賴品妍", 16],
    ["吳佳穎", "宋佳蓉", 11],
    ["謝孟哲", "顧維哲", 9],
    // 原型人物連帶：顧承澤是寫作圈核心、連婉婷是跨圈橋樑
    ["顧承澤", "沈若彤", 20],
    ["顧承澤", "方亦謙", 18],
    ["顧承澤", "唐語安", 17],
    ["顧承澤", "高志遠", 13],
    ["顧承澤", "羅文心", 12],
    ["顧承澤", "陳柏宇", 11],
    ["顧承澤", "周志豪", 10],
    ["顧承澤", "宋佳蓉", 15],
    ["顧承澤", "白曉晴", 14],
    ["連婉婷", "林子涵", 14],
    ["連婉婷", "何俊傑", 12],
    ["連婉婷", "陳婷婷", 13],
    ["連婉婷", "沈若彤", 11],
    ["連婉婷", "江承恩", 10],
    ["連婉婷", "蘇郁庭", 12],
    ["連婉婷", "高志遠", 9],
  ];
  for (const [a, b, w] of bridges) add(a, b, w);
  for (let i = 0; i < 36; i++) {
    const a = ALL_SPECS[Math.floor(rng() * ALL_SPECS.length)];
    const b = ALL_SPECS[Math.floor(rng() * ALL_SPECS.length)];
    if (a && b && a.cluster !== b.cluster) {
      add(a.name, b.name, 3 + Math.round(rng() * 12));
    }
  }
  return [...byKey.values()];
}

// Fictional "became friends" moment for the demo: a few months before
// the friend's first recorded interaction, deterministic per friend.
function friendSinceOf(months: MonthCounts[], salt: number): number | null {
  if (months.length === 0) return null;
  let first = Infinity;
  for (const m of months) {
    first = Math.min(first, m.year * 12 + (m.month - 1));
  }
  const start = first - (Math.abs(salt) % 11);
  return Date.UTC(Math.floor(start / 12), start % 12, 15);
}

function buildDemoDataset(): Dataset {
  const friends = ALL_SPECS.map((spec, i) => {
    const months = buildMonths(spec, 1234 + i * 7919);
    return {
      name: spec.name,
      months,
      profileUrl: null,
      friendSinceMs: friendSinceOf(months, i * 37 + spec.name.length),
    };
  });
  let totalEvents = 0;
  let yearMin: number | null = null;
  let yearMax: number | null = null;
  for (const f of friends) {
    for (const y of f.months) {
      totalEvents += y.likes + y.comments + y.msgSent + y.msgReceived + y.wall;
      yearMin = yearMin === null ? y.year : Math.min(yearMin, y.year);
      yearMax = yearMax === null ? y.year : Math.max(yearMax, y.year);
    }
  }
  return {
    hasData: true,
    ownerName: "示範使用者阿哲",
    importedAt: "2026-12-12T00:00:00.000Z",
    yearMin,
    yearMax,
    totalEvents,
    friends,
    edges: buildEdges(),
    posts: [],
  };
}

export const DEMO_DATASET: Dataset = buildDemoDataset();

/* ---- 示範貼文（貼文分析用，純虛構）----
   主題對不同小圈圈的吸引力不同、且歷年有演變（校園主題早期強、
   寫作與創業主題後期才出現）。每篇貼文依主題吸引力 × 朋友當年的
   活躍度抽樣回應者，讓「寫什麼主題能吸引哪個圈」在數據上看得出來。 */

export interface DemoPost {
  id: string;
  ts: number; // epoch ms
  text: string;
  topics: string[];
  responders: { name: string; kind: "comment" | "like" }[];
}

export const DEMO_CLUSTER_LABELS: string[] = [
  "大學同學", "第一份工作", "家人親戚", "寫作社群", "創業接案", "球友興趣",
  "老朋友", "高中同學", "研究所", "第二份工作", "興趣社團", "線上課程",
  "鄰居社區", "旅行旅伴",
];

interface PostTopic {
  label: string;
  years: [number, number];
  pop: number; // 基礎人氣
  affinity: Record<number, number>; // cluster → 吸引力（未列者 0.15 背景）
  lines: string[];
}

const POST_TOPICS: PostTopic[] = [
  {
    label: "校園回憶", years: [2012, 2019], pop: 1.15,
    affinity: { 0: 3.2, 7: 3, 8: 1.8, 6: 0.8 },
    lines: [
      "翻到大學時代的照片，那時候每天下課都往球場跑，誰還記得系館後面那家滷味攤？",
      "畢業這麼多年，還是最懷念宿舍半夜煮泡麵聊天的日子。",
      "今天路過學校附近，發現以前常去的書店還在，老闆居然還記得我。",
    ],
  },
  {
    label: "程式與接案", years: [2016, 2026], pop: 1.1,
    affinity: { 4: 3, 9: 2.8, 11: 1.8, 1: 1.4 },
    lines: [
      "新接的案子今天上線了，從接洽到交付整整兩個月，客戶一句「很滿意」就值了。",
      "最近把工作室的流程重新整理一遍，才發現以前浪費多少時間在重複的事情上。",
      "半夜 debug 到三點，最後發現是自己少打一個分號。這行就是這樣。",
    ],
  },
  {
    label: "寫作與出版", years: [2019, 2026], pop: 1.2,
    affinity: { 3: 3.2, 11: 1.8, 10: 1 },
    lines: [
      "新文章寫完了，這次談的是「怎麼把專業講得讓人聽得懂」，寫作果然是最好的思考整理。",
      "連續寫作第 21 天，小小的累積真的會長出不一樣的東西，謝謝一路留言的大家。",
      "收到讀者私訊說我的文章幫他度過低潮，這大概是寫作最值得的時刻。",
    ],
  },
  {
    label: "家庭與親子", years: [2012, 2026], pop: 1,
    affinity: { 2: 3.2, 12: 1.8, 6: 0.9 },
    lines: [
      "週末帶爸媽去吃他們念了很久的餐廳，看他們開心就覺得一切都好。",
      "家族聚餐全員到齊，這種畫面越長大越珍惜，先拍張照再說。",
      "阿嬤的拿手菜食譜終於問到了，回家試做一次，味道有八成像。",
    ],
  },
  {
    label: "旅行", years: [2012, 2026], pop: 1.25,
    affinity: { 13: 3.2, 10: 1.8, 6: 1.4, 0: 0.9 },
    lines: [
      "這次去福岡住了四天，博多站附近吃好吃滿，行程表根本是美食地圖。",
      "一個人去爬山看日出，山頂的風把這陣子的煩惱都吹散了。",
      "出差順便多留一天，把沒去過的老街走完，旅行就是要留一點空白。",
    ],
  },
  {
    label: "運動與球賽", years: [2012, 2024], pop: 1,
    affinity: { 5: 3.2, 10: 1.4 },
    lines: [
      "今天這場打得太過癮，最後一局逆轉勝，結束直接去吃宵夜慶祝。",
      "報名了下個月的路跑，這次目標是全程不走路，練起來！",
      "老球友難得全員到齊，輸贏不重要，笑聲最大聲就好。",
    ],
  },
  {
    label: "創業經營", years: [2021, 2026], pop: 1.15,
    affinity: { 4: 3.2, 9: 1.8, 3: 0.9 },
    lines: [
      "一人公司滿一年了，最大的心得是：把自己當成產品來經營，很多事就想通了。",
      "這個月接了兩個企業導入的案子，老闆想推動、基層抗拒，夾在中間最難的是溝通。",
      "把服務項目重新定價之後，案量少了但品質和收入都變好，少即是多。",
    ],
  },
  {
    label: "攝影", years: [2018, 2026], pop: 0.95,
    affinity: { 10: 3.2, 13: 1.4, 3: 0.9 },
    lines: [
      "清晨五點的海邊沒有人，這張照片等了三次日出才拍到想要的光。",
      "最近迷上用老鏡頭拍街景，畫面的味道跟數位銳利感完全不同。",
      "把這幾年拍的照片整理成冊，才發現自己去過這麼多地方。",
    ],
  },
  {
    label: "美食", years: [2012, 2026], pop: 1.05,
    affinity: { 12: 2, 2: 1.8, 10: 1.8, 6: 0.9 },
    lines: [
      "巷口新開的麵店湯頭很可以，這種巷子內的店最怕被太多人知道。",
      "自己煮了一桌菜招待朋友，備料兩小時、吃完二十分鐘，但很值得。",
      "為了這碗拉麵排了四十分鐘，結論：值得，但下次平日來。",
    ],
  },
  {
    label: "讀書與學習", years: [2012, 2026], pop: 0.95,
    affinity: { 11: 3, 3: 1.8, 8: 1.8 },
    lines: [
      "這本書看到一半就忍不住畫滿重點，關於「專注」的章節根本寫給我看的。",
      "報了一門線上課，第一週的作業就讓我重新想了一遍自己的工作方法。",
      "今年的閱讀目標默默達標了，分享一下我心中前三名，歡迎推坑。",
    ],
  },
  {
    label: "科技新知", years: [2013, 2026], pop: 1.05,
    affinity: { 4: 1.8, 9: 1.8, 11: 1.8, 1: 1.2 },
    lines: [
      "最近把 AI 工具接進日常工作流，寫作、整理資料都快了一截，重點還是人要會下判斷。",
      "換了新工作筆電之後效率差好多，工具順手真的會影響心情。",
      "試了幾個自動化服務，把每週重複的整理工作交出去，省下的時間拿去運動。",
    ],
  },
  {
    label: "生活日常", years: [2012, 2026], pop: 0.85,
    affinity: { 6: 1.8, 12: 1.8, 2: 1.4, 0: 0.8 },
    lines: [
      "今天天氣好到不像話，決定把工作帶去公園旁邊的咖啡廳，換個地方換個腦袋。",
      "整理房間清出兩大箱舊東西，斷捨離的爽感大概就是這樣。",
      "晚餐後去河濱散步一小時，回來覺得整個人都鬆了，推薦大家試試。",
    ],
  },
];

function generatePosts(specs: FriendSpec[], seed: number): DemoPost[] {
  const rng = mulberry32(seed);
  const intensityAt = (s: FriendSpec, year: number) => {
    const w = friendWindow(s);
    if (year < w.start || year > w.end) return 0;
    let v = Math.pow(s.decay, Math.abs(year - s.peak));
    if (s.comeback !== undefined) {
      v += 0.55 * Math.pow(0.7, Math.abs(year - s.comeback));
    }
    return v;
  };
  // Per (topic, year) responder sampler with cumulative weights, built
  // once and reused by every post of that topic-year — binary-search
  // picks keep even 20000-friend generation fast.
  const samplerCache = new Map<
    string,
    { pool: FriendSpec[]; cum: number[]; total: number }
  >();
  const samplerFor = (topic: PostTopic, year: number) => {
    const key = `${topic.label}|${year}`;
    const hit = samplerCache.get(key);
    if (hit) return hit;
    const pool: FriendSpec[] = [];
    const cum: number[] = [];
    let acc = 0;
    for (const s of specs) {
      const aff = topic.affinity[s.cluster] ?? 0.15;
      const w = aff * (0.25 + s.vol / 160) * intensityAt(s, year);
      if (w > 0.01) {
        acc += w;
        pool.push(s);
        cum.push(acc);
      }
    }
    const sampler = { pool, cum, total: acc };
    samplerCache.set(key, sampler);
    return sampler;
  };
  const posts: DemoPost[] = [];
  let seq = 0;
  for (let year = YEAR_MIN; year <= YEAR_MAX; year++) {
    const count = 7 + Math.floor(rng() * 6);
    for (let i = 0; i < count; i++) {
      const inEra = POST_TOPICS.filter(
        (t) => year >= t.years[0] && year <= t.years[1],
      );
      const pool = inEra.length > 0 ? inEra : POST_TOPICS;
      let tw = 0;
      for (const t of pool) tw += t.pop;
      let roll = rng() * tw;
      let topic = pool[0] ?? POST_TOPICS[0];
      for (const t of pool) {
        roll -= t.pop;
        if (roll <= 0) {
          topic = t;
          break;
        }
      }
      if (!topic) continue;
      const month = 1 + Math.floor(rng() * 12);
      const day = 1 + Math.floor(rng() * 28);
      const ts = Date.UTC(year, month - 1, day, 4 + Math.floor(rng() * 10));
      const text =
        topic.lines[Math.floor(rng() * topic.lines.length)] ?? topic.lines[0] ?? "";
      // Audience grows over the years; topic popularity scales the reach.
      const reach = (5 + (year - YEAR_MIN) * 3.4) * topic.pop;
      const total = Math.max(
        2,
        Math.round(reach * (0.45 + rng() * 0.9)),
      );
      // Weighted sampling of responders: cluster affinity × the friend's
      // own volume × how active they were that year.
      const sampler = samplerFor(topic, year);
      const responders: DemoPost["responders"] = [];
      const usedNames = new Set<string>();
      let guard = 0;
      while (responders.length < total && guard < total * 14) {
        guard++;
        const r = rng() * sampler.total;
        let lo = 0;
        let hi = sampler.cum.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((sampler.cum[mid] ?? 0) < r) lo = mid + 1;
          else hi = mid;
        }
        const picked = sampler.pool[lo];
        if (!picked || usedNames.has(picked.name)) continue;
        usedNames.add(picked.name);
        responders.push({
          name: picked.name,
          kind: rng() < 0.35 ? "comment" : "like",
        });
      }
      seq++;
      posts.push({
        id: `demo-post-${seq}`,
        ts,
        text,
        topics: [topic.label],
        responders,
      });
    }
  }
  return posts.sort((a, b) => b.ts - a.ts);
}

export const DEMO_POSTS: DemoPost[] = generatePosts(ALL_SPECS, 424242);

/* ---- 壓力測試規模（5000 / 20000 位）----
   同一套程式路徑、更大的量：姓名以索引組合保證不重複（姓氏 × 名字首字
   × 名字尾字的乘積遠大於 20000），再以固定種子洗牌避免同姓成排；
   每位朋友只產生高峰 ±2~3 年的月份（稀疏儲存），月份列物件共用
   （interning），邊保持稀疏（每人約 2~3 條）。產生結果快取，切換
   回來不重算。預設仍是 1000 位，這兩檔只供使用者實測效能。 */

export type StressScale = 5000 | 20000;

const stressCache = new Map<
  number,
  { dataset: Dataset; clusters: Record<string, number>; posts: DemoPost[] }
>();

export function getStressDemo(
  scale: StressScale,
): { dataset: Dataset; clusters: Record<string, number>; posts: DemoPost[] } {
  const cached = stressCache.get(scale);
  if (cached) return cached;
  const rng = mulberry32(777000 + scale);
  // Unique names by index construction, then a seeded shuffle.
  const order = Array.from({ length: scale }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i] ?? 0;
    order[i] = order[j] ?? 0;
    order[j] = tmp;
  }
  // Deduped pools make the index construction injective (the display
  // pools above repeat a few characters, which is fine for the 1000-tier
  // generator that guards with a Set, but not for index arithmetic).
  const sPool = [...new Set(SURNAMES)];
  const fPool = [...new Set(GIVEN_FIRST)];
  const tPool = [...new Set(GIVEN_SECOND)];
  const nameOf = (k: number): string => {
    const surname = sPool[k % sPool.length] ?? "陳";
    const first = fPool[Math.floor(k / sPool.length) % fPool.length] ?? "子";
    const second =
      tPool[Math.floor(k / (sPool.length * fPool.length)) % tPool.length] ??
      "宇";
    return surname + first + second;
  };
  const clusterIds = GEN_CLUSTER_SIZES.flatMap(([c, w]) =>
    Array.from({ length: w }, () => c),
  );
  const specs: FriendSpec[] = order.map((k, idx) => {
    const cluster =
      clusterIds[Math.floor((idx / scale) * clusterIds.length)] ?? 6;
    const profile = CLUSTER_PROFILES[cluster] ?? CLUSTER_PROFILES[6];
    const peak = profile
      ? profile.peakMin +
        Math.floor(rng() * (profile.peakMax - profile.peakMin + 1))
      : 2020;
    return {
      name: nameOf(k),
      cluster,
      peak,
      vol: Math.round(20 + Math.pow(rng(), 2.2) * 300),
      decay: profile
        ? profile.decayMin + rng() * (profile.decayMax - profile.decayMin)
        : 0.75,
      mix: profile?.mixes[0] ?? MIX.social,
      msgReceivedShare: 0.42 + rng() * 0.18,
      winHalf: 2 + Math.floor(rng() * 2),
    };
  });
  const clusters: Record<string, number> = Object.fromEntries(
    specs.map((s) => [s.name, s.cluster]),
  );
  const friends = specs.map((spec, i) => {
    const months = buildMonths(spec, 555000 + i * 131, true);
    return {
      name: spec.name,
      months,
      profileUrl: null,
      friendSinceMs: friendSinceOf(months, i * 53 + spec.name.length),
    };
  });
  // Sparse edges: ring links inside each cluster roster.
  const byKey = new Map<string, Edge>();
  const add = (a: string, b: string, weight: number) => {
    if (a === b || weight < 1) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}`;
    const existing = byKey.get(key);
    if (existing) existing.weight += weight;
    else byKey.set(key, { a: x, b: y, weight });
  };
  const byCluster = new Map<number, FriendSpec[]>();
  for (const s of specs) {
    const list = byCluster.get(s.cluster) ?? [];
    list.push(s);
    byCluster.set(s.cluster, list);
  }
  for (const members of byCluster.values()) {
    for (let i = 0; i < members.length; i++) {
      const a = members[i];
      if (!a) continue;
      const b1 = members[i + 1];
      if (b1) add(a.name, b1.name, 4 + Math.round(rng() * 20));
      const b2 = members[i + 2];
      if (b2 && rng() < 0.6) add(a.name, b2.name, 3 + Math.round(rng() * 14));
      const b5 = members[i + 5];
      if (b5 && rng() < 0.25) add(a.name, b5.name, 3 + Math.round(rng() * 10));
    }
  }
  let totalEvents = 0;
  for (const f of friends) {
    for (const m of f.months) {
      totalEvents += m.likes + m.comments + m.msgSent + m.msgReceived + m.wall;
    }
  }
  const dataset: Dataset = {
    hasData: true,
    ownerName: "示範使用者阿哲",
    importedAt: "2026-12-12T00:00:00.000Z",
    yearMin: YEAR_MIN,
    yearMax: YEAR_MAX,
    totalEvents,
    friends,
    edges: [...byKey.values()],
    posts: [],
  };
  const bundle = {
    dataset,
    clusters,
    posts: generatePosts(specs, 888000 + scale),
  };
  stressCache.set(scale, bundle);
  return bundle;
}
