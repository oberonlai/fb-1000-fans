// Drizzle schema for this space: the imported Facebook archive dataset,
// stored only as per-friend, per-month interaction statistics (never message
// text or post content).

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row table (id = 1) describing the currently imported archive.
export const datasetMeta = sqliteTable("dataset_meta", {
  id: integer("id").primaryKey(),
  ownerName: text("owner_name").notNull(),
  importedAt: integer("imported_at", { mode: "timestamp_ms" }).notNull(),
  yearMin: integer("year_min"),
  yearMax: integer("year_max"),
  totalEvents: integer("total_events").notNull(),
});

// One row per friend per calendar month (Asia/Taipei) with interaction counts.
export const friendMonths = sqliteTable("friend_months", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  friendName: text("friend_name").notNull(),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  likesReceived: integer("likes_received").notNull(),
  commentsReceived: integer("comments_received").notNull(),
  messagesSent: integer("messages_sent").notNull(),
  messagesReceived: integer("messages_received").notNull(),
  wallInteractions: integer("wall_interactions").notNull(),
  // Split of wallInteractions (my activity on the friend's posts):
  // comments I left vs. reactions I gave. Rows imported before this
  // split existed keep both at 0 with the total in wallInteractions —
  // the UI shows the remainder as an unclassified category.
  wallComments: integer("wall_comments").notNull().default(0),
  wallLikes: integer("wall_likes").notNull().default(0),
  // Messages the friend sent in group threads we both belong to.
  groupMessages: integer("group_msg").notNull().default(0),
  // Times the friend was tagged in my own posts.
  taggedInPosts: integer("tagged").notNull().default(0),
});

// When each friendship began (epoch ms), only when the archive's friends
// list carried a friended timestamp for that friend. Null/absent means
// the archive said nothing — the UI falls back to the first month with
// recorded interaction and labels it as such.
export const friendSince = sqliteTable("friend_since", {
  friendName: text("friend_name").primaryKey(),
  friendedMs: integer("friended_ms"),
});

// Friend <-> friend links derived from the archive: sharing a group message
// thread, or one friend commenting/reacting on another friend's post.
export const friendEdges = sqliteTable("friend_edges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  aName: text("a_name").notNull(),
  bName: text("b_name").notNull(),
  weight: integer("weight").notNull(),
});

// Per-friend Facebook profile URL, only when the archive itself carried a
// profile link / username / numeric id for that friend. Friends without
// one simply have no row — the UI never fabricates a URL.
export const friendProfiles = sqliteTable("friend_profiles", {
  friendName: text("friend_name").primaryKey(),
  profileUrl: text("profile_url").notNull(),
});

// The account owner's own posts (text + time) with the friends who
// responded to each (comment / reaction), for the post-analysis view.
// Responders are stored as a JSON array of {name, kind}; message text is
// never stored anywhere — only the owner's own post text.
export const posts = sqliteTable("posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postedAtMs: integer("posted_at_ms").notNull(),
  text: text("text").notNull(),
  responders: text("responders").notNull(),
});

// User-defined 小圈圈 (manual friend groups) for real-data mode. A friend
// belongs to at most one manual circle; membership overrides the
// automatic community detection everywhere (graph colors, post analysis).
export const circles = sqliteTable("circles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const circleMembers = sqliteTable("circle_members", {
  circleId: text("circle_id").notNull(),
  friendName: text("friend_name").notNull(),
});

// Real friend photos imported from the user's own avatar pack
// (avatars.json, captured by the bookmarklet in the user's browser).
// The image bytes live in blob storage under blobKey; friends without a
// row keep the generated initial avatar. The archive itself contains no
// photos — this table is only ever filled by the user's own import.
export const friendAvatars = sqliteTable("friend_avatars", {
  friendName: text("friend_name").primaryKey(),
  blobKey: text("blob_key").notNull(),
  contentType: text("content_type").notNull(),
});

// User-chosen names for AUTOMATIC communities, keyed by community index.
// Absence of a row means the neutral default label (圈子 N) is used; the
// name is never inferred from the members.
export const autoCircleNames = sqliteTable("auto_circle_names", {
  communityIndex: integer("community_index").primaryKey(),
  name: text("name").notNull(),
});

// Multi-membership overrides （主圈子＋附加圈子）: a friend may belong to
// several circles at once. circleKey is "auto:<communityIndex>" or
// "manual:<circleId>". Exactly one row per friend may have role
// 'primary' — it overrides the computed automatic community as the
// friend's main circle (graph territory/color, post-analysis bucket).
// 'secondary' rows are additional memberships. A friend with no primary
// row simply uses their computed automatic community as the main circle.
export const friendMemberships = sqliteTable("friend_memberships", {
  friendName: text("friend_name").notNull(),
  circleKey: text("circle_key").notNull(),
  role: text("role", { enum: ["primary", "secondary"] }).notNull(),
});
