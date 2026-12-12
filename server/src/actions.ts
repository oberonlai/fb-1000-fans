// Actions for this artifact: store and serve the Facebook archive dataset.
//
// The archive ZIP itself is parsed in the browser (see client/src/
// parseArchive.ts): only per-friend, per-month interaction counts and
// friend-to-friend link weights ever reach the server. Message text and post
// content are discarded during parsing and are never stored here.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { and, asc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

const monthCounts = z.object({
  year: z.number().int().min(2004).max(2100),
  month: z.number().int().min(1).max(12),
  likes: z.number().int().min(0).max(10_000_000),
  comments: z.number().int().min(0).max(10_000_000),
  msgSent: z.number().int().min(0).max(10_000_000),
  msgReceived: z.number().int().min(0).max(10_000_000),
  wall: z.number().int().min(0).max(10_000_000),
  // Split of `wall` (my comments on their posts / my reactions to their
  // posts) plus extra archive signals. Optional so older parsers still
  // validate; missing means 0.
  wallComments: z.number().int().min(0).max(10_000_000).optional(),
  wallLikes: z.number().int().min(0).max(10_000_000).optional(),
  groupMsg: z.number().int().min(0).max(10_000_000).optional(),
  tagged: z.number().int().min(0).max(10_000_000).optional(),
});

const friendInput = z.object({
  name: z.string().min(1).max(200),
  months: z.array(monthCounts).max(600),
  // Only a URL the archive itself supplied (profile link, or built from
  // its username / numeric id by the parser). Null when it carried none.
  profileUrl: z
    .string()
    .max(500)
    .regex(/^https:\/\/(www\.)?facebook\.com\//, "must be a facebook.com URL")
    .nullable()
    .optional(),
  // Epoch ms when the friendship began, only when the archive's friends
  // list carried a friended timestamp. Null when it carried none.
  friendSinceMs: z.number().int().min(0).max(4_102_444_800_000).nullable().optional(),
});

const edgeInput = z.object({
  a: z.string().min(1).max(200),
  b: z.string().min(1).max(200),
  weight: z.number().int().min(1).max(10_000_000),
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

const datasetResponse = z.object({
  hasData: z.boolean(),
  ownerName: z.string().nullable(),
  importedAt: z.string().nullable(),
  yearMin: z.number().nullable(),
  yearMax: z.number().nullable(),
  totalEvents: z.number(),
  friends: z.array(
    z.object({
      name: z.string(),
      months: z.array(monthCounts),
      profileUrl: z.string().nullable(),
      friendSinceMs: z.number().nullable(),
    }),
  ),
  edges: z.array(edgeInput),
  posts: z.array(
    z.object({
      id: z.number(),
      ts: z.number(),
      text: z.string(),
      responders: z.array(responder),
    }),
  ),
});

type DatasetResponse = z.infer<typeof datasetResponse>;

export const Actions = {
  getDataset: defineAction({
    description:
      "Returns the imported Facebook archive dataset: per-friend per-month interaction counts and friend-to-friend links, or hasData=false when nothing has been imported yet.",
    request: z.object({}),
    response: datasetResponse,
    async handler(ctx): Promise<DatasetResponse> {
      const db = ctx.db<typeof schema>();
      const [meta] = await db.select().from(schema.datasetMeta).limit(1);
      if (!meta) {
        return {
          hasData: false,
          ownerName: null,
          importedAt: null,
          yearMin: null,
          yearMax: null,
          totalEvents: 0,
          friends: [],
          edges: [],
          posts: [],
        };
      }
      const monthRows = await db
        .select()
        .from(schema.friendMonths)
        .orderBy(asc(schema.friendMonths.year), asc(schema.friendMonths.month));
      const edgeRows = await db.select().from(schema.friendEdges);
      const postRows = await db
        .select()
        .from(schema.posts)
        .orderBy(asc(schema.posts.postedAtMs));
      const profileRows = await db.select().from(schema.friendProfiles);
      const profileOf = new Map(profileRows.map((p) => [p.friendName, p.profileUrl]));
      const sinceRows = await db.select().from(schema.friendSince);
      const sinceOf = new Map(sinceRows.map((p) => [p.friendName, p.friendedMs]));
      const byFriend = new Map<string, z.infer<typeof monthCounts>[]>();
      for (const row of monthRows) {
        const list = byFriend.get(row.friendName) ?? [];
        list.push({
          year: row.year,
          month: row.month,
          likes: row.likesReceived,
          comments: row.commentsReceived,
          msgSent: row.messagesSent,
          msgReceived: row.messagesReceived,
          wall: row.wallInteractions,
          wallComments: row.wallComments,
          wallLikes: row.wallLikes,
          groupMsg: row.groupMessages,
          tagged: row.taggedInPosts,
        });
        byFriend.set(row.friendName, list);
      }
      // Friends known from the friend list but with zero counted months
      // still surface (with their profile URL when present).
      for (const name of profileOf.keys()) {
        if (!byFriend.has(name)) byFriend.set(name, []);
      }
      for (const name of sinceOf.keys()) {
        if (!byFriend.has(name)) byFriend.set(name, []);
      }
      return {
        hasData: true,
        ownerName: meta.ownerName,
        importedAt: meta.importedAt.toISOString(),
        yearMin: meta.yearMin,
        yearMax: meta.yearMax,
        totalEvents: meta.totalEvents,
        friends: [...byFriend.entries()].map(([name, months]) => ({
          name,
          months,
          profileUrl: profileOf.get(name) ?? null,
          friendSinceMs: sinceOf.get(name) ?? null,
        })),
        edges: edgeRows.map((e) => ({ a: e.aName, b: e.bName, weight: e.weight })),
        posts: postRows.map((p) => {
          let responders: z.infer<typeof responder>[] = [];
          try {
            const parsed: unknown = JSON.parse(p.responders);
            if (Array.isArray(parsed)) {
              responders = parsed.filter(
                (r): r is z.infer<typeof responder> =>
                  typeof r === "object" &&
                  r !== null &&
                  typeof (r as { name?: unknown }).name === "string" &&
                  ((r as { kind?: unknown }).kind === "comment" ||
                    (r as { kind?: unknown }).kind === "like"),
              );
            }
          } catch {
            responders = [];
          }
          return { id: p.id, ts: p.postedAtMs, text: p.text, responders };
        }),
      };
    },
  }),

  importDataset: defineAction({
    description:
      "Replaces the stored dataset with interaction statistics parsed from a Facebook data archive (counts only, no message or post content).",
    request: z.object({
      ownerName: z.string().min(1).max(200),
      friends: z.array(friendInput).max(20000),
      edges: z.array(edgeInput).max(100000),
      posts: z.array(postInput).max(50000).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      friendCount: z.number(),
      totalEvents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let totalEvents = 0;
      let yearMin: number | null = null;
      let yearMax: number | null = null;
      const monthInserts: (typeof schema.friendMonths.$inferInsert)[] = [];
      for (const friend of args.friends) {
        for (const y of friend.months) {
          totalEvents += y.likes + y.comments + y.msgSent + y.msgReceived + y.wall;
          yearMin = yearMin === null ? y.year : Math.min(yearMin, y.year);
          yearMax = yearMax === null ? y.year : Math.max(yearMax, y.year);
          monthInserts.push({
            friendName: friend.name,
            year: y.year,
            month: y.month,
            likesReceived: y.likes,
            commentsReceived: y.comments,
            messagesSent: y.msgSent,
            messagesReceived: y.msgReceived,
            wallInteractions: y.wall,
            wallComments: y.wallComments ?? 0,
            wallLikes: y.wallLikes ?? 0,
            groupMessages: y.groupMsg ?? 0,
            taggedInPosts: y.tagged ?? 0,
          });
        }
      }
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.friendMonths),
        db.delete(schema.friendEdges),
        db.delete(schema.friendProfiles),
        db.delete(schema.friendSince),
        db.delete(schema.posts),
        db.delete(schema.datasetMeta),
        db.insert(schema.datasetMeta).values({
          id: 1,
          ownerName: args.ownerName,
          importedAt: new Date(),
          yearMin,
          yearMax,
          totalEvents,
        }),
      ];
      const profileInserts = args.friends
        .filter((f) => f.profileUrl)
        .map((f) => ({ friendName: f.name, profileUrl: f.profileUrl as string }));
      for (let i = 0; i < profileInserts.length; i += 400) {
        statements.push(
          db.insert(schema.friendProfiles).values(profileInserts.slice(i, i + 400)),
        );
      }
      const sinceInserts = args.friends
        .filter((f) => f.friendSinceMs !== null && f.friendSinceMs !== undefined)
        .map((f) => ({
          friendName: f.name,
          friendedMs: f.friendSinceMs as number,
        }));
      for (let i = 0; i < sinceInserts.length; i += 400) {
        statements.push(
          db.insert(schema.friendSince).values(sinceInserts.slice(i, i + 400)),
        );
      }
      // Chunk inserts so a large friend list stays in modest statements.
      for (let i = 0; i < monthInserts.length; i += 400) {
        statements.push(db.insert(schema.friendMonths).values(monthInserts.slice(i, i + 400)));
      }
      const edgeInserts = args.edges.map((e) => ({ aName: e.a, bName: e.b, weight: e.weight }));
      for (let i = 0; i < edgeInserts.length; i += 400) {
        statements.push(db.insert(schema.friendEdges).values(edgeInserts.slice(i, i + 400)));
      }
      const postInserts = (args.posts ?? []).map((p) => ({
        postedAtMs: p.ts,
        text: p.text,
        responders: JSON.stringify(p.responders),
      }));
      for (let i = 0; i < postInserts.length; i += 400) {
        statements.push(db.insert(schema.posts).values(postInserts.slice(i, i + 400)));
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true as const, friendCount: args.friends.length, totalEvents };
    },
  }),

  clearDataset: defineAction({
    description: "Deletes the imported archive dataset and all derived statistics.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.friendMonths),
        db.delete(schema.friendEdges),
        db.delete(schema.friendProfiles),
        db.delete(schema.friendSince),
        db.delete(schema.posts),
        db.delete(schema.friendAvatars),
        db.delete(schema.datasetMeta),
      ]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getAvatars: defineAction({
    description:
      "Returns the imported real friend photos as servable URLs, keyed by friend name. Friends without an imported photo are absent (the UI keeps their initial avatar).",
    request: z.object({}),
    response: z.object({
      avatars: z.array(z.object({ friendName: z.string(), url: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.friendAvatars);
      const avatars: { friendName: string; url: string }[] = [];
      for (const r of rows) {
        const url = await ctx.blobs.getUrl(r.blobKey);
        if (url) avatars.push({ friendName: r.friendName, url });
      }
      return { avatars };
    },
  }),

  importAvatars: defineAction({
    description:
      "Stores friend photos from the user's own avatar pack (matched client-side from avatars.json): image bytes go to blob storage, one row per friend. Re-importing a friend replaces their photo.",
    request: z.object({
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
    }),
    response: z.object({ ok: z.literal(true), stored: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let stored = 0;
      for (const e of args.entries) {
        const binary = atob(e.dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        if (bytes.length === 0) continue;
        const blobKey = `avatars/${encodeURIComponent(e.friendName)}`;
        await ctx.blobs.put(blobKey, bytes, { contentType: e.mimeType });
        await db.batch([
          db
            .delete(schema.friendAvatars)
            .where(eq(schema.friendAvatars.friendName, e.friendName)),
          db.insert(schema.friendAvatars).values({
            friendName: e.friendName,
            blobKey,
            contentType: e.mimeType,
          }),
        ]);
        stored++;
      }
      ctx.invalidateQueries();
      return { ok: true as const, stored };
    },
  }),

  listCircles: defineAction({
    description:
      "Lists the user's manual friend circles (小圈圈） — id and name only; memberships come from getMemberships.",
    request: z.object({}),
    response: z.object({
      circles: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const circleRows = await db
        .select()
        .from(schema.circles)
        .orderBy(asc(schema.circles.createdAt));
      return {
        circles: circleRows.map((c) => ({ id: c.id, name: c.name })),
      };
    },
  }),

  createCircle: defineAction({
    description: "Creates a manual friend circle with a user-chosen name.",
    request: z.object({
      id: z.string().min(1).max(100),
      name: z.string().trim().min(1).max(50),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.circles).values({
        id: args.id,
        name: args.name,
        createdAt: new Date(),
      });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  renameCircle: defineAction({
    description: "Renames a manual friend circle.",
    request: z.object({
      id: z.string().min(1).max(100),
      name: z.string().trim().min(1).max(50),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.circles)
        .set({ name: args.name })
        .where(eq(schema.circles.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteCircle: defineAction({
    description: "Deletes a manual friend circle and every membership pointing at it.",
    request: z.object({ id: z.string().min(1).max(100) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.circleMembers).where(eq(schema.circleMembers.circleId, args.id)),
        db
          .delete(schema.friendMemberships)
          .where(eq(schema.friendMemberships.circleKey, `manual:${args.id}`)),
        db.delete(schema.circles).where(eq(schema.circles.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listAutoCircleNames: defineAction({
    description:
      "Lists the user's custom names for automatic communities (小圈圈）, keyed by community index.",
    request: z.object({}),
    response: z.object({
      names: z.array(z.object({ index: z.number(), name: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.autoCircleNames);
      return {
        names: rows.map((r) => ({ index: r.communityIndex, name: r.name })),
      };
    },
  }),

  setAutoCircleName: defineAction({
    description: "Sets (or replaces) the user's custom name for an automatic community.",
    request: z.object({
      index: z.number().int().min(-1).max(100000),
      name: z.string().trim().min(1).max(50),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db
          .delete(schema.autoCircleNames)
          .where(eq(schema.autoCircleNames.communityIndex, args.index)),
        db.insert(schema.autoCircleNames).values({
          communityIndex: args.index,
          name: args.name,
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  resetAutoCircleName: defineAction({
    description: "Removes the user's custom name for an automatic community, restoring the default label.",
    request: z.object({ index: z.number().int().min(-1).max(100000) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.autoCircleNames)
        .where(eq(schema.autoCircleNames.communityIndex, args.index));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getMemberships: defineAction({
    description:
      "Returns all circle membership overrides: per friend an optional primary circle key (auto:<index> or manual:<id>) plus any secondary circle keys.",
    request: z.object({}),
    response: z.object({
      memberships: z.array(
        z.object({
          friendName: z.string(),
          circleKey: z.string(),
          role: z.enum(["primary", "secondary"]),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.friendMemberships);
      return {
        memberships: rows.map((r) => ({
          friendName: r.friendName,
          circleKey: r.circleKey,
          role: r.role,
        })),
      };
    },
  }),

  setPrimaryCircle: defineAction({
    description:
      "Sets a friend's main （主） circle key, or clears the override (null) so the computed automatic community is the main circle again.",
    request: z.object({
      friendName: z.string().min(1).max(200),
      circleKey: z
        .string()
        .regex(/^(auto:-?\d+|manual:.+)$/, "must be a circle key")
        .max(200)
        .nullable(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const statements: BatchItem<"sqlite">[] = [
        db
          .delete(schema.friendMemberships)
          .where(
            and(
              eq(schema.friendMemberships.friendName, args.friendName),
              eq(schema.friendMemberships.role, "primary"),
            ),
          ),
      ];
      if (args.circleKey) {
        // The new main circle cannot also stay a secondary membership.
        statements.push(
          db
            .delete(schema.friendMemberships)
            .where(
              and(
                eq(schema.friendMemberships.friendName, args.friendName),
                eq(schema.friendMemberships.circleKey, args.circleKey),
              ),
            ),
          db.insert(schema.friendMemberships).values({
            friendName: args.friendName,
            circleKey: args.circleKey,
            role: "primary" as const,
          }),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addSecondaryCircle: defineAction({
    description: "Adds a friend to a circle as an additional （附加） membership, keeping their main circle unchanged.",
    request: z.object({
      friendName: z.string().min(1).max(200),
      circleKey: z
        .string()
        .regex(/^(auto:-?\d+|manual:.+)$/, "must be a circle key")
        .max(200),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.friendMemberships)
        .where(eq(schema.friendMemberships.friendName, args.friendName));
      // Already a member (as main or additional) — nothing to add.
      if (existing.some((r) => r.circleKey === args.circleKey)) {
        return { ok: true as const };
      }
      await db.insert(schema.friendMemberships).values({
        friendName: args.friendName,
        circleKey: args.circleKey,
        role: "secondary" as const,
      });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  removeSecondaryCircle: defineAction({
    description: "Removes a friend's additional （附加） membership in a circle.",
    request: z.object({
      friendName: z.string().min(1).max(200),
      circleKey: z.string().max(200),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.friendMemberships)
        .where(
          and(
            eq(schema.friendMemberships.friendName, args.friendName),
            eq(schema.friendMemberships.circleKey, args.circleKey),
            eq(schema.friendMemberships.role, "secondary"),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  importBackup: defineAction({
    description:
      "Replaces all manual edits (manual circles, automatic-circle names, friend circle memberships) with the contents of a backup file the user exported earlier.",
    request: z.object({
      manualCircles: z
        .array(
          z.object({
            id: z.string().min(1).max(100),
            name: z.string().trim().min(1).max(50),
          }),
        )
        .max(500),
      autoNames: z
        .array(
          z.object({
            index: z.number().int().min(-1).max(100000),
            name: z.string().trim().min(1).max(50),
          }),
        )
        .max(1000),
      memberships: z
        .array(
          z.object({
            friendName: z.string().min(1).max(200),
            primary: z
              .string()
              .regex(/^(auto:-?\d+|manual:.+)$/, "must be a circle key")
              .max(200)
              .nullable(),
            secondary: z
              .array(
                z
                  .string()
                  .regex(/^(auto:-?\d+|manual:.+)$/, "must be a circle key")
                  .max(200),
              )
              .max(50),
          }),
        )
        .max(20000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.circleMembers),
        db.delete(schema.friendMemberships),
        db.delete(schema.autoCircleNames),
        db.delete(schema.circles),
      ];
      const now = Date.now();
      const circleInserts = args.manualCircles.map((c, i) => ({
        id: c.id,
        name: c.name,
        createdAt: new Date(now + i),
      }));
      for (let i = 0; i < circleInserts.length; i += 400) {
        statements.push(
          db.insert(schema.circles).values(circleInserts.slice(i, i + 400)),
        );
      }
      const nameInserts = args.autoNames.map((n) => ({
        communityIndex: n.index,
        name: n.name,
      }));
      for (let i = 0; i < nameInserts.length; i += 400) {
        statements.push(
          db
            .insert(schema.autoCircleNames)
            .values(nameInserts.slice(i, i + 400)),
        );
      }
      const memberInserts: (typeof schema.friendMemberships.$inferInsert)[] =
        [];
      for (const m of args.memberships) {
        if (m.primary) {
          memberInserts.push({
            friendName: m.friendName,
            circleKey: m.primary,
            role: "primary" as const,
          });
        }
        for (const key of m.secondary) {
          if (key === m.primary) continue;
          memberInserts.push({
            friendName: m.friendName,
            circleKey: key,
            role: "secondary" as const,
          });
        }
      }
      for (let i = 0; i < memberInserts.length; i += 400) {
        statements.push(
          db
            .insert(schema.friendMemberships)
            .values(memberInserts.slice(i, i + 400)),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  clearMemberships: defineAction({
    description:
      "Clears every manual circle setting for a friend, returning them to pure automatic grouping.",
    request: z.object({ friendName: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.friendMemberships)
        .where(eq(schema.friendMemberships.friendName, args.friendName));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
