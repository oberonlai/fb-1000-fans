// Browser-side parser for a Facebook "Download Your Information" archive.
//
// The ZIP (or loose JSON files) never leaves the device: this module walks
// the archive's JSON, extracts ONLY interaction statistics — who, which
// year-month, how many likes / comments / messages / wall interactions —
// plus friend-to-friend links, and discards everything else. Message text
// and post content are read for nothing and never stored or sent anywhere.

import { unzipSync } from "fflate";

export interface MonthCounts {
  year: number;
  month: number;
  likes: number;
  comments: number;
  msgSent: number;
  msgReceived: number;
  wall: number;
  wallComments: number;
  wallLikes: number;
  groupMsg: number;
  tagged: number;
}

export interface ParsedPost {
  ts: number; // epoch ms
  text: string;
  responders: { name: string; kind: "comment" | "like" }[];
}

export interface ParsedDataset {
  ownerName: string;
  friends: {
    name: string;
    months: MonthCounts[];
    profileUrl: string | null;
    friendSinceMs: number | null;
  }[];
  edges: { a: string; b: string; weight: number }[];
  posts: ParsedPost[];
  stats: {
    filesRead: number;
    messagesCounted: number;
    commentsCounted: number;
    reactionsCounted: number;
  };
}

const monthFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "numeric",
});

// Absolute month index (year * 12 + month - 1) in Asia/Taipei.
function monthIdxOfMs(ms: number): number {
  let year = NaN;
  let month = NaN;
  for (const part of monthFmt.formatToParts(new Date(ms))) {
    if (part.type === "year") year = Number(part.value);
    if (part.type === "month") month = Number(part.value);
  }
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    const d = new Date(ms);
    year = d.getFullYear();
    month = d.getMonth() + 1;
  }
  return year * 12 + (month - 1);
}

// Official Facebook archives sometimes store UTF-8 names as if each byte were
// a Latin-1 character. Repair only that case. A name that already contains a
// character above U+00FF is real Unicode and must be kept; truncating it to
// one byte turns names such as 周振驊 into "h/J".
function fixName(raw: string): string {
  const s = raw.trim();
  if (!s || !/[^\u0000-\u007f]/.test(s)) return s;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0xff) return s;
  }
  try {
    const bytes = Uint8Array.from(s, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (decoded !== s && !decoded.includes("\uFFFD")) return decoded.trim();
  } catch {
    // Not mojibake — keep the original.
  }
  return s;
}

type Counts = Omit<MonthCounts, "year" | "month">;
const emptyCounts = (): Counts => ({
  likes: 0,
  comments: 0,
  msgSent: 0,
  msgReceived: 0,
  wall: 0,
  wallComments: 0,
  wallLikes: 0,
  groupMsg: 0,
  tagged: 0,
});

// A friend's Facebook profile URL, ONLY from data the archive itself
// carries for that friend: an explicit profile link, a username (vanity),
// or a numeric id. Returns null when the archive says nothing — the UI
// then shows no link rather than a fabricated one.
function profileUrlOf(rec: Record<string, unknown>): string | null {
  const rawUrl = str(
    rec["profile_url"] ?? rec["profileUrl"] ?? rec["url"] ?? rec["href"] ?? rec["link"],
  ).trim();
  if (rawUrl && /facebook\.com\//i.test(rawUrl)) {
    const absolute = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl.replace(/^\/+/, "")}`;
    return absolute.replace(/^https?:\/\/(?:www\.)?facebook\.com\//i, "https://www.facebook.com/");
  }
  const username = str(rec["username"] ?? rec["vanity"] ?? rec["screen_name"]).trim();
  if (/^[A-Za-z0-9.]{3,64}$/.test(username)) {
    return `https://www.facebook.com/${username}`;
  }
  const idRaw = rec["id"] ?? rec["uid"] ?? rec["fbid"];
  const id = typeof idRaw === "number" ? String(idRaw) : str(idRaw).trim();
  if (/^\d{5,}$/.test(id)) {
    return `https://www.facebook.com/profile.php?id=${id}`;
  }
  return null;
}

class Aggregator {
  private byFriend = new Map<string, Map<number, Counts>>();
  private edgeMap = new Map<string, number>();
  private profileUrls = new Map<string, string>();
  private friendSince = new Map<string, number>();

  setProfileUrl(name: string, url: string | null) {
    const clean = fixName(name);
    if (clean && url && !this.profileUrls.has(clean)) {
      this.profileUrls.set(clean, url);
    }
  }

  // Friended timestamp from the friends list (epoch seconds in the
  // archive). Only the earliest plausible value is kept.
  setFriendSince(name: string, tsSec: number) {
    const clean = fixName(name);
    if (!clean || !Number.isFinite(tsSec) || tsSec <= 0) return;
    const ms = tsSec * 1000;
    const cur = this.friendSince.get(clean);
    if (cur === undefined || ms < cur) this.friendSince.set(clean, ms);
  }

  add(name: string, ms: number, field: keyof Counts, n = 1) {
    const clean = fixName(name);
    if (!clean) return;
    let months = this.byFriend.get(clean);
    if (!months) {
      months = new Map();
      this.byFriend.set(clean, months);
    }
    const idx = monthIdxOfMs(ms);
    const counts = months.get(idx) ?? emptyCounts();
    counts[field] += n;
    months.set(idx, counts);
  }

  ensureFriend(name: string) {
    const clean = fixName(name);
    if (clean && !this.byFriend.has(clean)) this.byFriend.set(clean, new Map());
  }

  addEdge(a: string, b: string, weight: number) {
    const ca = fixName(a);
    const cb = fixName(b);
    if (!ca || !cb || ca === cb) return;
    const key = ca < cb ? `${ca}\u0000${cb}` : `${cb}\u0000${ca}`;
    this.edgeMap.set(key, (this.edgeMap.get(key) ?? 0) + weight);
  }

  result(
    ownerName: string,
    stats: ParsedDataset["stats"],
    posts: ParsedPost[] = [],
  ): ParsedDataset {
    const friends = [...this.byFriend.entries()].map(([name, months]) => ({
      name,
      profileUrl: this.profileUrls.get(name) ?? null,
      friendSinceMs: this.friendSince.get(name) ?? null,
      months: [...months.entries()]
        .map(([idx, c]) => ({
          year: Math.floor(idx / 12),
          month: (idx % 12) + 1,
          ...c,
        }))
        .sort((x, y) => x.year - y.year || x.month - y.month),
    }));
    const edges = [...this.edgeMap.entries()]
      .map(([key, weight]) => {
        const [a = "", b = ""] = key.split("\u0000");
        return { a, b, weight };
      })
      // Group-thread pairing also pairs everyone with the owner; only
      // friend-to-friend links belong in the dataset.
      .filter((e) => e.a !== ownerName && e.b !== ownerName);
    return { ownerName, friends, edges, posts, stats };
  }
}

interface ArchiveFile {
  path: string;
  read: () => Promise<string>;
}

async function collectFiles(files: File[]): Promise<ArchiveFile[]> {
  const out: ArchiveFile[] = [];
  const decoder = new TextDecoder("utf-8");
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      const buf = new Uint8Array(await file.arrayBuffer());
      // Only JSON entries are decompressed; media files in the archive are
      // skipped entirely, which keeps big archives fast and light.
      const entries = unzipSync(buf, {
        filter: (f) => /\.json$/i.test(f.name) && !f.name.endsWith("/"),
      });
      for (const [path, bytes] of Object.entries(entries)) {
        if (bytes.length === 0) continue;
        out.push({ path, read: async () => decoder.decode(bytes) });
      }
    } else if (/\.json$/i.test(file.name)) {
      out.push({ path: file.name, read: () => file.text() });
    }
  }
  return out;
}

function baseName(path: string): string {
  return (path.split("/").pop() ?? path).toLowerCase();
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// Title patterns in English and Traditional Chinese archive exports. The
// structured author/actor field decides direction; titles only supply the
// other party's name when they name one.
const ON_YOUR_POST =
  /(?:commented on|reacted to|likes?|shared) your (?:post|photo|video|status|comment)|在你的(?:貼文|帖子|相片|照片|影片)(?:中|上)?(?:留言|表示|按讚|分享)/;
const ON_THEIR_POST =
  /(?:commented on|reacted to)\s+(.+?)['’]s\s+(?:post|photo|video|status|comment)|在\s*(.+?)\s*的(?:貼文|帖子|相片|照片|影片)(?:中|上)?(?:留言|表示|按讚)/;

function theirPostOwner(title: string): string | null {
  const m = ON_THEIR_POST.exec(title);
  const name = m?.[1] ?? m?.[2];
  return name ? fixName(name) : null;
}

export async function parseArchive(
  files: File[],
  onProgress: (message: string) => void,
): Promise<ParsedDataset> {
  const archiveFiles = await collectFiles(files);
  if (archiveFiles.length === 0) {
    throw new Error("找不到可讀取的 JSON 檔案。請選擇 Facebook 資料封存的 ZIP 檔，或封存內的 JSON 檔案。");
  }
  const agg = new Aggregator();
  const stats = { filesRead: 0, messagesCounted: 0, commentsCounted: 0, reactionsCounted: 0 };

  // Pass 1: profile info (owner name) and the friends list.
  let ownerName = "";
  const senderCounts = new Map<string, number>();
  const messageFiles: ArchiveFile[] = [];
  const activityFiles: ArchiveFile[] = [];
  const postFiles: ArchiveFile[] = [];

  for (const file of archiveFiles) {
    const base = baseName(file.path);
    const lowerPath = file.path.toLowerCase();
    if (/message_\d+\.json$/.test(base) && lowerPath.includes("message")) {
      messageFiles.push(file);
      continue;
    }
    if (/^your_posts/.test(base) && base.endsWith(".json")) {
      postFiles.push(file);
      continue;
    }
    if (/comment|reaction|like|posts_and_comments/.test(base)) {
      activityFiles.push(file);
      continue;
    }
    if (base === "_quick_import_metadata.json") {
      try {
        const root = asRecord(JSON.parse(await file.read()));
        const lists = [
          ...asArray(root?.["friends_source_partial"]),
          ...asArray(root?.["interactions_source_aggregate"]),
        ];
        const commentersByMetaPost = new Map<string, Set<string>>();
        for (const item of lists) {
          const rec = asRecord(item);
          if (!rec) continue;
          const name = fixName(str(rec["name"]));
          agg.ensureFriend(name);
          agg.setProfileUrl(name, profileUrlOf(rec));
          for (const idRaw of asArray(rec["post_ids"])) {
            const id = typeof idRaw === "number" ? String(idRaw) : str(idRaw).trim();
            if (!id || !name) continue;
            const set = commentersByMetaPost.get(id) ?? new Set<string>();
            set.add(name);
            commentersByMetaPost.set(id, set);
          }
        }
        // Quick exports often keep the post link only in metadata, not on
        // each comment. Same-post names are an estimate, not official mutuals.
        for (const names of commentersByMetaPost.values()) {
          const list = [...names].slice(0, 40);
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              agg.addEdge(list[i] ?? "", list[j] ?? "", 1);
            }
          }
        }
        stats.filesRead++;
      } catch { /* metadata is optional */ }
      continue;
    }
    if (/^(friends|friends_and_followers|followers)(_\d+)?\.json$/.test(base) || base === "friends.json") {
      try {
        const root = asRecord(JSON.parse(await file.read()));
        const list = asArray(root?.["friends_v2"] ?? root?.["friends"] ?? root?.["followers_v2"]);
        for (const item of list) {
          const rec = asRecord(item);
          if (rec) {
            agg.ensureFriend(str(rec["name"]));
            agg.setProfileUrl(str(rec["name"]), profileUrlOf(rec));
            const ts = rec["timestamp"];
            if (typeof ts === "number") {
              agg.setFriendSince(str(rec["name"]), ts);
            }
          }
        }
        stats.filesRead++;
      } catch { /* skip unreadable file */ }
      continue;
    }
    if (/profile_information|personal_information/.test(base)) {
      try {
        const root = asRecord(JSON.parse(await file.read()));
        const profile = asRecord(root?.["profile_v2"] ?? root?.["profile"]);
        const name = asRecord(profile?.["name"]);
        ownerName = fixName(str(name?.["full_name"] ?? profile?.["name"] ?? ""));
        stats.filesRead++;
      } catch { /* skip unreadable file */ }
    }
  }

  // Pass 2: messages — counts and participants only; content is never read.
  const groupThreadsSeen = new Set<string>();
  for (const file of messageFiles) {
    onProgress(`正在讀取訊息紀錄…（${stats.messagesCounted.toLocaleString()} 則已計入）`);
    let root: Record<string, unknown> | null = null;
    try {
      root = asRecord(JSON.parse(await file.read()));
    } catch {
      continue;
    }
    if (!root) continue;
    stats.filesRead++;
    const participants = asArray(root["participants"])
      .map((p) => fixName(str(asRecord(p)?.["name"])))
      .filter(Boolean);
    const threadKey = str(root["thread_path"]) || file.path.replace(/message_\d+\.json$/i, "");
    const isGroup = participants.length > 2;
    if (isGroup && !groupThreadsSeen.has(threadKey)) {
      groupThreadsSeen.add(threadKey);
      for (let i = 0; i < participants.length; i++) {
        for (let j = i + 1; j < participants.length; j++) {
          agg.addEdge(participants[i] ?? "", participants[j] ?? "", 3);
        }
      }
    }
    for (const raw of asArray(root["messages"])) {
      const msg = asRecord(raw);
      if (!msg) continue;
      const sender = fixName(str(msg["sender_name"]));
      const ms = typeof msg["timestamp_ms"] === "number" ? msg["timestamp_ms"] : 0;
      if (!sender || !ms) continue;
      stats.messagesCounted++;
      senderCounts.set(sender, (senderCounts.get(sender) ?? 0) + 1);
      // Owner is resolved after this pass; record raw events keyed by sender
      // and by "the other participants" via a temporary encoding: we store
      // per-sender received counts now, and sent counts once owner is known
      // is impossible retroactively — so buffer minimal tuples instead.
      bufferedMessages.push({ sender, ms, participants, isGroup });
    }
  }

  if (!ownerName) {
    // The most frequent sender across all threads is almost always the owner.
    let best = "";
    let bestCount = 0;
    for (const [name, count] of senderCounts) {
      if (count > bestCount) {
        best = name;
        bestCount = count;
      }
    }
    ownerName = best;
  }
  if (!ownerName) {
    // Connector quick exports have no profile file and no messages. The
    // metadata names the account; otherwise any name works, because sent
    // messages are absent and received comments already name the author.
    ownerName = "我";
  }

  for (const { sender, ms, participants, isGroup } of bufferedMessages) {
    if (sender === ownerName) {
      // My messages in a group thread can't be attributed to one friend,
      // so only 1-to-1 messages count as msgSent.
      if (!isGroup) {
        for (const p of participants) {
          if (p !== ownerName) agg.add(p, ms, "msgSent");
        }
      }
    } else if (isGroup) {
      // His messages in a shared group thread are their own signal,
      // kept apart from 1-to-1 messages so neither is double-counted.
      agg.add(sender, ms, "groupMsg");
    } else {
      agg.add(sender, ms, "msgReceived");
    }
  }
  bufferedMessages.length = 0;

  // Pass 3: comments and reactions (received on my content, mine on friends'
  // walls, and friend-on-friend activity named in titles). Responses TO my
  // content are also collected as events so they can be attributed to my
  // own posts afterwards (post analysis).
  const responseEvents: { name: string; ms: number; kind: "comment" | "like"; postId: string }[] = [];
  const commentersByPost = new Map<string, Set<string>>();
  const postIdOf = (rec: Record<string, unknown> | null) =>
    rec ? str(rec["post_id"] ?? rec["postId"]).trim() : "";
  for (const file of activityFiles) {
    onProgress("正在讀取留言與心情紀錄…");
    let root: unknown = null;
    try {
      root = JSON.parse(await file.read());
    } catch {
      continue;
    }
    stats.filesRead++;
    const wrapped = asRecord(root);
    const entries = asArray(
      wrapped?.["comments_v2"] ?? wrapped?.["reactions_v2"] ?? root,
    );
    for (const raw of entries) {
      const entry = asRecord(raw);
      if (!entry) continue;
      const title = str(entry["title"]);
      const topTs = typeof entry["timestamp"] === "number" ? entry["timestamp"] * 1000 : 0;
      for (const dataRaw of asArray(entry["data"])) {
        const data = asRecord(dataRaw);
        if (!data) continue;
        const comment = asRecord(data["comment"]);
        if (comment) {
          const author = fixName(str(comment["author"]));
          const ms =
            typeof comment["timestamp"] === "number" ? comment["timestamp"] * 1000 : topTs;
          if (!author || !ms) continue;
          stats.commentsCounted++;
          const target = theirPostOwner(title);
          if (author === ownerName) {
            if (target && target !== ownerName) {
              agg.add(target, ms, "wall");
              agg.add(target, ms, "wallComments");
            }
          } else if (target && target !== ownerName && target !== author) {
            agg.addEdge(author, target, 1);
          } else if (!target || target === ownerName || ON_YOUR_POST.test(title) || title === "") {
            agg.add(author, ms, "comments");
            const postId = postIdOf(comment) || postIdOf(entry);
            responseEvents.push({ name: author, ms, kind: "comment", postId });
            if (postId) {
              const set = commentersByPost.get(postId) ?? new Set<string>();
              set.add(author);
              commentersByPost.set(postId, set);
            }
          }
          continue;
        }
        const reaction = asRecord(data["reaction"]);
        if (reaction) {
          const actor = fixName(str(reaction["actor"]));
          if (!actor || !topTs) continue;
          stats.reactionsCounted++;
          const target = theirPostOwner(title);
          if (actor === ownerName) {
            if (target && target !== ownerName) {
              agg.add(target, topTs, "wall");
              agg.add(target, topTs, "wallLikes");
            }
          } else if (target && target !== ownerName && target !== actor) {
            agg.addEdge(actor, target, 1);
          } else if (!target || target === ownerName || ON_YOUR_POST.test(title) || title === "") {
            agg.add(actor, topTs, "likes");
            responseEvents.push({
              name: actor,
              ms: topTs,
              kind: "like",
              postId: postIdOf(reaction) || postIdOf(entry),
            });
          }
        }
      }
    }
  }

  // Same-post commenters are an estimated link, not official mutual friends.
  // Only records that carry post_id are linked; missing ids stay unlinked.
  for (const names of commentersByPost.values()) {
    const list = [...names].slice(0, 40);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        agg.addEdge(list[i] ?? "", list[j] ?? "", 1);
      }
    }
  }

  // Pass 4: my own posts (text + time). A response with post_id is attached
  // to that post. Otherwise it is attributed to the most recent post at or
  // before it (within 45 days); that time match is an estimate.
  const ownPosts: ParsedPost[] = [];
  const postsById = new Map<string, ParsedPost>();
  for (const file of postFiles) {
    let root: unknown = null;
    try {
      root = JSON.parse(await file.read());
    } catch {
      continue;
    }
    stats.filesRead++;
    const entries = Array.isArray(root)
      ? root
      : asArray(asRecord(root)?.["posts"]);
    for (const raw of entries) {
      const entry = asRecord(raw);
      if (!entry) continue;
      const tsSec = typeof entry["timestamp"] === "number" ? entry["timestamp"] : 0;
      if (!tsSec) continue;
      let text = "";
      for (const dataRaw of asArray(entry["data"])) {
        const data = asRecord(dataRaw);
        const postText = data ? str(data["post"]) : "";
        if (postText) {
          text = postText;
          break;
        }
      }
      text = fixName(text).slice(0, 10000);
      if (!text) continue;
      const post: ParsedPost = { ts: tsSec * 1000, text, responders: [] };
      ownPosts.push(post);
      const postId = postIdOf(entry);
      if (postId) postsById.set(postId, post);
      // Friends tagged in my post: an extractable per-friend signal the
      // archive carries on the post entry itself.
      for (const tagRaw of asArray(entry["tags"])) {
        const tagName = fixName(str(asRecord(tagRaw)?.["name"]));
        if (tagName && tagName !== ownerName) {
          agg.add(tagName, tsSec * 1000, "tagged");
        }
      }
    }
  }
  ownPosts.sort((a, b) => a.ts - b.ts);
  responseEvents.sort((a, b) => a.ms - b.ms);
  const WINDOW_MS = 45 * 24 * 3600 * 1000;
  let postPtr = -1;
  for (const ev of responseEvents) {
    if (ev.postId) {
      const linked = postsById.get(ev.postId);
      if (linked && linked.responders.length < 400) {
        linked.responders.push({ name: ev.name, kind: ev.kind });
      }
      continue;
    }
    while (
      postPtr + 1 < ownPosts.length &&
      (ownPosts[postPtr + 1]?.ts ?? Infinity) <= ev.ms
    ) {
      postPtr++;
    }
    const post = postPtr >= 0 ? ownPosts[postPtr] : undefined;
    if (post && ev.ms - post.ts <= WINDOW_MS && post.responders.length < 400) {
      post.responders.push({ name: ev.name, kind: ev.kind });
    }
  }

  const dataset = agg.result(ownerName, stats, ownPosts);
  const withActivity = dataset.friends.filter((f) => f.months.length > 0);
  if (withActivity.length === 0) {
    throw new Error(
      "封存已讀取，但沒有找到可計入的互動紀錄。請確認匯出時有勾選「貼文」、「留言和心情」、「訊息」與「朋友和追蹤者」，且格式為 JSON。",
    );
  }
  onProgress("解析完成，正在儲存統計…");
  return dataset;
}

// Buffered message tuples live at module scope only during a parse run.
const bufferedMessages: {
  sender: string;
  ms: number;
  participants: string[];
  isGroup: boolean;
}[] = [];
