ALTER TABLE `friend_months` ADD COLUMN `wall_comments` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `friend_months` ADD COLUMN `wall_likes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `friend_months` ADD COLUMN `group_msg` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `friend_months` ADD COLUMN `tagged` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `friend_since` (
	`friend_name` text PRIMARY KEY NOT NULL,
	`friended_ms` integer
);
