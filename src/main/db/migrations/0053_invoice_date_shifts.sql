CREATE TABLE `invoice_date_shifts` (
	`operation_id` text PRIMARY KEY NOT NULL,
	`days` integer NOT NULL,
	`reason` text NOT NULL,
	`disclosed` integer NOT NULL,
	`created_at` text NOT NULL
);
