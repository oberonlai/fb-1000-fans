DROP TABLE friend_years;
--> statement-breakpoint
CREATE TABLE friend_months (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  friend_name TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL,
  likes_received INTEGER NOT NULL,
  comments_received INTEGER NOT NULL,
  messages_sent INTEGER NOT NULL,
  messages_received INTEGER NOT NULL,
  wall_interactions INTEGER NOT NULL
);
