CREATE TABLE `friend_avatars` (
	`friend_name` text PRIMARY KEY NOT NULL,
	`blob_key` text NOT NULL,
	`content_type` text NOT NULL
);
