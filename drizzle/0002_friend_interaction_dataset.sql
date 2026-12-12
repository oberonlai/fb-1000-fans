DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE dataset_meta (
  id INTEGER PRIMARY KEY,
  owner_name TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  year_min INTEGER,
  year_max INTEGER,
  total_events INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE friend_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  friend_name TEXT NOT NULL,
  year INTEGER NOT NULL,
  likes_received INTEGER NOT NULL,
  comments_received INTEGER NOT NULL,
  messages_sent INTEGER NOT NULL,
  messages_received INTEGER NOT NULL,
  wall_interactions INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE friend_edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  a_name TEXT NOT NULL,
  b_name TEXT NOT NULL,
  weight INTEGER NOT NULL
);
