CREATE TABLE `posts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`posted_at_ms` integer NOT NULL,
	`text` text NOT NULL,
	`responders` text NOT NULL
);
