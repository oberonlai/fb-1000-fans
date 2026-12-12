type FriendIn = {
  name: string;
  months: {
    year: number;
    month: number;
    likes: number;
    comments: number;
    msgSent: number;
    msgReceived: number;
    wall: number;
  }[];
  profileUrl: string | null;
  friendSinceMs: number | null;
};

export type QuickImportResult = {
  ownerName: string;
  friends: FriendIn[];
  edges: { a: string; b: string; weight: number }[];
  posts: {
    ts: number;
    text: string;
    responders: { name: string; kind: "comment" | "like" }[];
  }[];
  avatars: { friendName: string; dataUrl: string }[];
  eventCount: number;
  scrapedAt: number;
};

const FB_URL = /^https:\/\/(www\.)?facebook\.com\//;

function monthOf(ts: number): { year: number; month: number } {
  const d = new Date(ts);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 80) return null;
  return name;
}

function cleanUrl(value: unknown): string | null {
  if (typeof value !== "string" || !FB_URL.test(value)) return null;
  return value.slice(0, 500);
}

export function parseQuickImport(raw: unknown): QuickImportResult {
  if (!raw || typeof raw !== "object") throw new Error("不是 JSON 物件");
  const file = raw as Record<string, unknown>;
  if (file.kind !== "fb1000-quick") {
    throw new Error("這不是快速匯入檔。請選書籤下載的 quick-import.json。");
  }
  const scrapedAt =
    typeof file.scrapedAt === "number" && file.scrapedAt > 0
      ? file.scrapedAt
      : Date.now();
  const byName = new Map<string, FriendIn>();
  const avatars: { friendName: string; dataUrl: string }[] = [];

  const touch = (name: string, url: string | null) => {
    let row = byName.get(name);
    if (!row) {
      row = {
        name,
        months: [],
        profileUrl: url,
        friendSinceMs: null,
      };
      byName.set(name, row);
    } else if (!row.profileUrl && url) {
      row.profileUrl = url;
    }
    return row;
  };

  const addCount = (
    name: string,
    url: string | null,
    ts: number,
    field: "likes" | "comments",
  ) => {
    const row = touch(name, url);
    const { year, month } = monthOf(ts);
    if (year < 2004 || year > 2100) return;
    let bucket = row.months.find((m) => m.year === year && m.month === month);
    if (!bucket) {
      bucket = {
        year,
        month,
        likes: 0,
        comments: 0,
        msgSent: 0,
        msgReceived: 0,
        wall: 0,
      };
      row.months.push(bucket);
    }
    bucket[field] += 1;
  };

  const friends = Array.isArray(file.friends) ? file.friends : [];
  for (const item of friends.slice(0, 800)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = cleanName(rec.name);
    if (!name) continue;
    touch(name, cleanUrl(rec.profileUrl));
    if (
      typeof rec.avatar === "string" &&
      rec.avatar.startsWith("data:image/") &&
      avatars.length < 80
    ) {
      avatars.push({ friendName: name, dataUrl: rec.avatar });
    }
  }

  let eventCount = 0;
  const events = Array.isArray(file.events) ? file.events : [];
  for (const item of events.slice(0, 3000)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = cleanName(rec.name);
    if (!name) continue;
    const ts = typeof rec.ts === "number" ? rec.ts : scrapedAt;
    const url = cleanUrl(rec.profileUrl);
    if (rec.kind === "friend") {
      const row = touch(name, url);
      row.friendSinceMs = row.friendSinceMs ?? ts;
      eventCount += 1;
      continue;
    }
    if (rec.kind === "like" || rec.kind === "comment") {
      addCount(name, url, ts, rec.kind === "like" ? "likes" : "comments");
      eventCount += 1;
    }
  }

  const posts: QuickImportResult["posts"] = [];
  const edgeWeight = new Map<string, number>();
  const incoming = Array.isArray(file.posts) ? file.posts : [];
  for (const item of incoming.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === "string" ? rec.text.trim().slice(0, 2000) : "";
    if (!text) continue;
    const ts = typeof rec.ts === "number" ? rec.ts : scrapedAt;
    const responders: { name: string; kind: "comment" | "like" }[] = [];
    const seen = new Set<string>();
    const list = Array.isArray(rec.responders) ? rec.responders : [];
    for (const person of list.slice(0, 200)) {
      if (!person || typeof person !== "object") continue;
      const p = person as Record<string, unknown>;
      const name = cleanName(p.name);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const kind = p.kind === "like" ? "like" : "comment";
      responders.push({ name, kind });
      addCount(name, null, ts, kind === "like" ? "likes" : "comments");
    }
    if (responders.length === 0) continue;
    posts.push({ ts, text, responders: responders.slice(0, 200) });
    const commenters = responders.filter((r) => r.kind === "comment").map((r) => r.name);
    for (let i = 0; i < commenters.length && edgeWeight.size < 8000; i++) {
      for (let j = i + 1; j < commenters.length; j++) {
        const a = commenters[i] < commenters[j] ? commenters[i] : commenters[j];
        const b = commenters[i] < commenters[j] ? commenters[j] : commenters[i];
        if (!a || !b) continue;
        const key = `${a}\u0000${b}`;
        edgeWeight.set(key, (edgeWeight.get(key) ?? 0) + 1);
      }
    }
  }

  if (byName.size === 0) {
    throw new Error("檔案裡沒有朋友或互動。請先在 Facebook 按「抓這一頁」。");
  }

  const edges = [...edgeWeight.entries()].slice(0, 8000).map(([key, weight]) => {
    const [a, b] = key.split("\u0000");
    return { a: a ?? "", b: b ?? "", weight };
  });

  return {
    ownerName: "我",
    friends: [...byName.values()].slice(0, 5000),
    edges,
    posts,
    avatars,
    eventCount,
    scrapedAt,
  };
}

export type DatasetSource = {
  kind: "archive" | "quick";
  scrapedAt: number | null;
  note: string;
};
