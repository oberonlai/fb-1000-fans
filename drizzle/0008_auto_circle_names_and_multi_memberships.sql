CREATE TABLE `auto_circle_names` (
	`community_index` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `friend_memberships` (
	`friend_name` text NOT NULL,
	`circle_key` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY (`friend_name`, `circle_key`)
);
--> statement-breakpoint
INSERT INTO `friend_memberships` (`friend_name`, `circle_key`, `role`)
SELECT `friend_name`, 'manual:' || `circle_id`, 'primary' FROM `circle_members`;
