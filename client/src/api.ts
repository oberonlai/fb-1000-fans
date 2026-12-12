// Local, browser-only implementation of the 18 actions that used to live in
// server/src/actions.ts. All data is kept in the visitor's IndexedDB; nothing
// is ever sent to a server. Names, arguments and response shapes mirror the
// original actions exactly.

import { z } from "zod";
import { queryClient } from "./queryClient";

// ---------- types ----------

const monthCounts = z.object({
  year: z.number().int().min(2004).max(2100),
  month: z.number().int().min(1).max(12),
  likes: z.number().int().min(0),
  comments: z.number().int().min(0),
  msgSent: z.number().int().min(0),
  msgReceived: z.number().int().min(0),
  wall: z.number().int().min(0),
  wallComments: z.number().int().min(0).optional(),
  wallLikes: z.number().int().min(0).optional(),
  groupMsg: z.number().int().min(0).optional(),
  tagged: z.number().int().min(0).optional(),
});
type MonthCounts = z.infer<typeof monthCounts>;

const friendInput = z.object({
  name: z.string().min(1).max(200),
  months: z.array(monthCounts).max(600),
  profileUrl: z
    .string()
    .max(500)
    .regex(/^https:\/\/(www\.)?facebook\.com\//, "must be a facebook.com URL")
    .nullable()
    .optional(),
  friendSinceMs: z.number().int().min(0).max(4_102_444_800_000).nullable().optional(),
});

const edgeInput = z.object({
  a: z.string().min(1).max(200),
  b: z.string().min(1).max(200),
  weight: z.number().int().min(1),
});

const responder = z.object({
  name: z.string().min(1).max(200),
  kind: z.enum(["comment", "like"]),
});

const postInput = z.object({
  ts: z.number().int().min(0).max(4_102_444_800_000),
  text: z.string().min(1).max(10000),
  responders: z.array(responder).max(1000),
});

const circleKey = z.string().regex(/^(auto:-?\d+|manual:.+)$/, "must be a circle key").max(200);
const circleName = z.string().trim().min(1).max(50);
const autoIndex = z.number().int().min(-1).max(100000);

type Ok = { ok: true };
const OK: Ok = { ok: true };

type Dataset = {
  hasData: boolean;
  ownerName: string | null;
  importedAt: string | null;
  yearMin: number | null;
  yearMax: number | null;
  totalEvents: number;
  friends: {
    name: string;
    months: MonthCounts[];
    profileUrl: string | null;
    friendSinceMs: number | null;
  }[];
  edges: { a: string; b: string; weight: number }[];
  posts: {
    id: number;
    ts: number;
    text: string;
    responders: { name: string; kind: "comment" | "like" }[];
  }[];
};

type Membership = { friendName: string; circleKey: string; role: "primary" | "secondary" };

// ---------- IndexedDB ----------

const DB_NAME = "fb-1000-fans";
const STORE = "kv";
const AVATAR_STORE = "avatars";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE);
        req.result.createObjectStore(AVATAR_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const v = await run<T>(STORE, "readonly", (s) => s.get(key));
  return v === undefined ? fallback : v;
}

async function kvSet(key: string, value: unknown): Promise<void> {
  await run(STORE, "readwrite", (s) => {
    s.put(value, key);
  });
}

async function kvDelete(key: string): Promise<void> {
  await run(STORE, "readwrite", (s) => {
    s.delete(key);
  });
}

// Serialize read-modify-write sequences so concurrent mutations don't race.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

const emptyDataset = (): Dataset => ({
  hasData: false,
  ownerName: null,
  importedAt: null,
  yearMin: null,
  yearMax: null,
  totalEvents: 0,
  friends: [],
  edges: [],
  posts: [],
});

// ---------- actions ----------

const actions = {
  async getDataset(_args: Record<string, never>): Promise<Dataset> {
    return kvGet<Dataset>("dataset", emptyDataset());
  },

  async importDataset(raw: {
    ownerName: string;
    friends: z.input<typeof friendInput>[];
    edges: z.input<typeof edgeInput>[];
    posts?: z.input<typeof postInput>[] | undefined;
  }): Promise<{ ok: true; friendCount: number; totalEvents: number }> {
    const args = z
      .object({
        ownerName: z.string().min(1).max(200),
        friends: z.array(friendInput).max(20000),
        edges: z.array(edgeInput).max(100000),
        posts: z.array(postInput).max(50000).optional(),
      })
      .parse(raw);
    let totalEvents = 0;
    let yearMin: number | null = null;
    let yearMax: number | null = null;
    const friends: Dataset["friends"] = args.friends.map((f) => {
      const months = f.months
        .map((y) => {
          totalEvents += y.likes + y.comments + y.msgSent + y.msgReceived + y.wall;
          yearMin = yearMin === null ? y.year : Math.min(yearMin, y.year);
          yearMax = yearMax === null ? y.year : Math.max(yearMax, y.year);
          return {
            ...y,
            wallComments: y.wallComments ?? 0,
            wallLikes: y.wallLikes ?? 0,
            groupMsg: y.groupMsg ?? 0,
            tagged: y.tagged ?? 0,
          };
        })
        .sort((p, q) => p.year - q.year || p.month - q.month);
      return {
        name: f.name,
        months,
        profileUrl: f.profileUrl ?? null,
        friendSinceMs: f.friendSinceMs ?? null,
      };
    });
    const posts = [...(args.posts ?? [])]
      .sort((p, q) => p.ts - q.ts)
      .map((p, i) => ({ id: i + 1, ts: p.ts, text: p.text, responders: p.responders }));
    const dataset: Dataset = {
      hasData: true,
      ownerName: args.ownerName,
      importedAt: new Date().toISOString(),
      yearMin,
      yearMax,
      totalEvents,
      friends,
      edges: args.edges.map((e) => ({ a: e.a, b: e.b, weight: e.weight })),
      posts,
    };
    await serial(async () => {
      await kvSet("dataset", dataset);
      await kvSet("datasetSource", {
        kind: "archive",
        scrapedAt: null,
        note: "",
      });
    });
    return { ok: true, friendCount: friends.length, totalEvents };
  },

  async clearDataset(_args: Record<string, never>): Promise<Ok> {
    await serial(async () => {
      await kvDelete("dataset");
      await kvDelete("datasetSource");
      await run(AVATAR_STORE, "readwrite", (s) => {
        s.clear();
      });
    });
    return OK;
  },

  async getDatasetSource(_args: Record<string, never>): Promise<{
    kind: "archive" | "quick";
    scrapedAt: number | null;
    note: string;
  } | null> {
    return kvGet("datasetSource", null);
  },

  async setDatasetSource(raw: {
    kind: "archive" | "quick";
    scrapedAt: number | null;
    note: string;
  }): Promise<Ok> {
    const args = z
      .object({
        kind: z.enum(["archive", "quick"]),
        scrapedAt: z.number().int().nullable(),
        note: z.string().max(200),
      })
      .parse(raw);
    await serial(() => kvSet("datasetSource", args));
    return OK;
  },

  async getAvatars(_args: Record<string, never>): Promise<{
    avatars: { friendName: string; url: string }[];
  }> {
    const db = await openDb();
    const rows = await new Promise<{ key: string; blob: Blob }[]>((resolve, reject) => {
      const out: { key: string; blob: Blob }[] = [];
      const tx = db.transaction(AVATAR_STORE, "readonly");
      const req = tx.objectStore(AVATAR_STORE).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) {
          out.push({ key: String(cur.key), blob: cur.value as Blob });
          cur.continue();
        } else {
          resolve(out);
        }
      };
      req.onerror = () => reject(req.error);
    });
    return {
      avatars: rows.map((r) => ({ friendName: r.key, url: urlFor(r.key, r.blob) })),
    };
  },

  async importAvatars(raw: {
    entries: { friendName: string; dataBase64: string; mimeType: "image/jpeg" | "image/png" | "image/webp" }[];
  }): Promise<{ ok: true; stored: number }> {
    const args = z
      .object({
        entries: z
          .array(
            z.object({
              friendName: z.string().min(1).max(200),
              dataBase64: z.string().min(1).max(600_000),
              mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
            }),
          )
          .min(1)
          .max(200),
      })
      .parse(raw);
    let stored = 0;
    for (const e of args.entries) {
      const binary = atob(e.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if (bytes.length === 0) continue;
      const blob = new Blob([bytes], { type: e.mimeType });
      await serial(() =>
        run(AVATAR_STORE, "readwrite", (s) => {
          s.put(blob, e.friendName);
        }),
      );
      revokeUrl(e.friendName);
      stored++;
    }
    return { ok: true, stored };
  },

  async listCircles(_args: Record<string, never>): Promise<{ circles: { id: string; name: string }[] }> {
    return { circles: await kvGet<{ id: string; name: string }[]>("circles", []) };
  },

  async createCircle(raw: { id: string; name: string }): Promise<Ok> {
    const args = z.object({ id: z.string().min(1).max(100), name: circleName }).parse(raw);
    await serial(async () => {
      const list = await kvGet<{ id: string; name: string }[]>("circles", []);
      if (list.some((c) => c.id === args.id)) throw new Error("circle id already exists");
      await kvSet("circles", [...list, { id: args.id, name: args.name }]);
    });
    return OK;
  },

  async renameCircle(raw: { id: string; name: string }): Promise<Ok> {
    const args = z.object({ id: z.string().min(1).max(100), name: circleName }).parse(raw);
    await serial(async () => {
      const list = await kvGet<{ id: string; name: string }[]>("circles", []);
      await kvSet(
        "circles",
        list.map((c) => (c.id === args.id ? { ...c, name: args.name } : c)),
      );
    });
    return OK;
  },

  async deleteCircle(raw: { id: string }): Promise<Ok> {
    const args = z.object({ id: z.string().min(1).max(100) }).parse(raw);
    await serial(async () => {
      const list = await kvGet<{ id: string; name: string }[]>("circles", []);
      await kvSet(
        "circles",
        list.filter((c) => c.id !== args.id),
      );
      const ms = await kvGet<Membership[]>("memberships", []);
      await kvSet(
        "memberships",
        ms.filter((m) => m.circleKey !== `manual:${args.id}`),
      );
    });
    return OK;
  },

  async listAutoCircleNames(_args: Record<string, never>): Promise<{
    names: { index: number; name: string }[];
  }> {
    return { names: await kvGet<{ index: number; name: string }[]>("autoNames", []) };
  },

  async setAutoCircleName(raw: { index: number; name: string }): Promise<Ok> {
    const args = z.object({ index: autoIndex, name: circleName }).parse(raw);
    await serial(async () => {
      const list = await kvGet<{ index: number; name: string }[]>("autoNames", []);
      await kvSet("autoNames", [...list.filter((n) => n.index !== args.index), args]);
    });
    return OK;
  },

  async resetAutoCircleName(raw: { index: number }): Promise<Ok> {
    const args = z.object({ index: autoIndex }).parse(raw);
    await serial(async () => {
      const list = await kvGet<{ index: number; name: string }[]>("autoNames", []);
      await kvSet(
        "autoNames",
        list.filter((n) => n.index !== args.index),
      );
    });
    return OK;
  },

  async getMemberships(_args: Record<string, never>): Promise<{ memberships: Membership[] }> {
    return { memberships: await kvGet<Membership[]>("memberships", []) };
  },

  async setPrimaryCircle(raw: { friendName: string; circleKey: string | null }): Promise<Ok> {
    const args = z
      .object({ friendName: z.string().min(1).max(200), circleKey: circleKey.nullable() })
      .parse(raw);
    await serial(async () => {
      const ms = await kvGet<Membership[]>("memberships", []);
      let next = ms.filter((m) => !(m.friendName === args.friendName && m.role === "primary"));
      if (args.circleKey) {
        next = next.filter(
          (m) => !(m.friendName === args.friendName && m.circleKey === args.circleKey),
        );
        next.push({ friendName: args.friendName, circleKey: args.circleKey, role: "primary" });
      }
      await kvSet("memberships", next);
    });
    return OK;
  },

  async addSecondaryCircle(raw: { friendName: string; circleKey: string }): Promise<Ok> {
    const args = z.object({ friendName: z.string().min(1).max(200), circleKey }).parse(raw);
    await serial(async () => {
      const ms = await kvGet<Membership[]>("memberships", []);
      if (ms.some((m) => m.friendName === args.friendName && m.circleKey === args.circleKey)) return;
      await kvSet("memberships", [
        ...ms,
        { friendName: args.friendName, circleKey: args.circleKey, role: "secondary" },
      ]);
    });
    return OK;
  },

  async removeSecondaryCircle(raw: { friendName: string; circleKey: string }): Promise<Ok> {
    const args = z
      .object({ friendName: z.string().min(1).max(200), circleKey: z.string().max(200) })
      .parse(raw);
    await serial(async () => {
      const ms = await kvGet<Membership[]>("memberships", []);
      await kvSet(
        "memberships",
        ms.filter(
          (m) =>
            !(
              m.friendName === args.friendName &&
              m.circleKey === args.circleKey &&
              m.role === "secondary"
            ),
        ),
      );
    });
    return OK;
  },

  async clearMemberships(raw: { friendName: string }): Promise<Ok> {
    const args = z.object({ friendName: z.string().min(1).max(200) }).parse(raw);
    await serial(async () => {
      const ms = await kvGet<Membership[]>("memberships", []);
      await kvSet(
        "memberships",
        ms.filter((m) => m.friendName !== args.friendName),
      );
    });
    return OK;
  },

  async importBackup(raw: {
    manualCircles: { id: string; name: string }[];
    autoNames: { index: number; name: string }[];
    memberships: { friendName: string; primary: string | null; secondary: string[] }[];
  }): Promise<Ok> {
    const args = z
      .object({
        manualCircles: z.array(z.object({ id: z.string().min(1).max(100), name: circleName })).max(500),
        autoNames: z.array(z.object({ index: autoIndex, name: circleName })).max(1000),
        memberships: z
          .array(
            z.object({
              friendName: z.string().min(1).max(200),
              primary: circleKey.nullable(),
              secondary: z.array(circleKey).max(50),
            }),
          )
          .max(20000),
      })
      .parse(raw);
    const memberships: Membership[] = [];
    for (const m of args.memberships) {
      if (m.primary) {
        memberships.push({ friendName: m.friendName, circleKey: m.primary, role: "primary" });
      }
      for (const key of m.secondary) {
        if (key === m.primary) continue;
        memberships.push({ friendName: m.friendName, circleKey: key, role: "secondary" });
      }
    }
    await serial(async () => {
      await kvSet("circles", args.manualCircles);
      await kvSet("autoNames", args.autoNames);
      await kvSet("memberships", memberships);
    });
    return OK;
  },
};

// ---------- avatar object URLs ----------

const urlCache = new Map<string, { blob: Blob; url: string }>();
function urlFor(name: string, blob: Blob): string {
  const hit = urlCache.get(name);
  if (hit && hit.blob.size === blob.size && hit.blob.type === blob.type) return hit.url;
  if (hit) URL.revokeObjectURL(hit.url);
  const url = URL.createObjectURL(blob);
  urlCache.set(name, { blob, url });
  return url;
}
function revokeUrl(name: string) {
  const hit = urlCache.get(name);
  if (hit) URL.revokeObjectURL(hit.url);
  urlCache.delete(name);
}

// ---------- public client ----------

type Actions = typeof actions;
type Reads = "getDataset" | "getDatasetSource" | "getAvatars" | "listCircles" | "listAutoCircleNames" | "getMemberships";

// Same call style as before: `api.getDataset({})`. Mutations invalidate all
// cached queries afterwards (the old server did this via ctx.invalidateQueries).
function wrap<K extends keyof Actions>(name: K): Actions[K] {
  const fn = actions[name] as (a: never) => Promise<unknown>;
  const isRead = (["getDataset", "getDatasetSource", "getAvatars", "listCircles", "listAutoCircleNames", "getMemberships"] as Reads[]).includes(
    name as Reads,
  );
  return (async (args: never) => {
    const result = await fn(args);
    if (!isRead) void queryClient.invalidateQueries();
    return result;
  }) as Actions[K];
}

export const api = Object.fromEntries(
  (Object.keys(actions) as (keyof Actions)[]).map((k) => [k, wrap(k)]),
) as Actions;

export type ApiRequest<T extends Record<string, (a: never) => unknown>, K extends keyof T> = Parameters<T[K]>[0];
export type ApiResponse<T extends Record<string, (...a: never[]) => Promise<unknown>>, K extends keyof T> =
  Awaited<ReturnType<T[K]>>;
