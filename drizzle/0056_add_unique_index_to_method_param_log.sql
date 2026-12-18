DELETE FROM `method_param_log` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `method_param_log`
	GROUP BY `method`, `source`, `before`, `after`, `note`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `method_param_log_unique` ON `method_param_log` (`method`, `source`, `before`, `after`, `note`);
