CREATE TABLE `actors` (
	`id` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL,
	`capacity` integer NOT NULL,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`seen` integer NOT NULL,
	`zone` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `nearby` ON `actors` (`zone`,`role`,`lat`,`lng`,`seen`);--> statement-breakpoint
CREATE TABLE `limits` (
	`key` text PRIMARY KEY NOT NULL,
	`window` integer NOT NULL,
	`hits` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`customer` text NOT NULL,
	`restaurant` text NOT NULL,
	`zone` text NOT NULL,
	`idem` text NOT NULL,
	`payload` text NOT NULL,
	`total` real NOT NULL,
	`status` text NOT NULL,
	`payment` text,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`drop_lat` real NOT NULL,
	`drop_lng` real NOT NULL,
	`created` integer NOT NULL,
	`updated` integer NOT NULL,
	`rider` text,
	`offered` text,
	`offer` text,
	`due` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_request` ON `orders` (`customer`,`idem`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_event` ON `orders` (`payment`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_offer` ON `orders` (`offer`);--> statement-breakpoint
CREATE INDEX `dispatch_queue` ON `orders` (`zone`,`status`,`rider`,`due`);--> statement-breakpoint
CREATE INDEX `reservations` ON `orders` (`offered`,`due`);--> statement-breakpoint
CREATE INDEX `loads` ON `orders` (`rider`,`status`);--> statement-breakpoint
CREATE INDEX `history` ON `orders` (`customer`,`created`);