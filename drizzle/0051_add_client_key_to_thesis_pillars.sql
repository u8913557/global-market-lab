WITH `ranked` AS (
	SELECT
		`p`.`id` AS `id`,
		ROW_NUMBER() OVER (
			PARTITION BY `p`.`thesis_id`, `p`.`title`, `p`.`expectation`, `p`.`current_status`, `p`.`trend`
			ORDER BY
				(SELECT COUNT(*) FROM `thesis_updates` AS `u` WHERE `u`.`pillar_id` = `p`.`id`) DESC,
				`p`.`updated_at` DESC,
				`p`.`id` DESC
		) AS `rn`,
		FIRST_VALUE(`p`.`id`) OVER (
			PARTITION BY `p`.`thesis_id`, `p`.`title`, `p`.`expectation`, `p`.`current_status`, `p`.`trend`
			ORDER BY
				(SELECT COUNT(*) FROM `thesis_updates` AS `u` WHERE `u`.`pillar_id` = `p`.`id`) DESC,
				`p`.`updated_at` DESC,
				`p`.`id` DESC
		) AS `keeper_id`
	FROM `thesis_pillars` AS `p`
)
UPDATE `thesis_updates`
SET `pillar_id` = (
	SELECT `keeper_id` FROM `ranked` WHERE `ranked`.`id` = `thesis_updates`.`pillar_id`
)
WHERE `pillar_id` IN (SELECT `id` FROM `ranked` WHERE `rn` > 1);
--> statement-breakpoint
WITH `ranked` AS (
	SELECT
		`p`.`id` AS `id`,
		ROW_NUMBER() OVER (
			PARTITION BY `p`.`thesis_id`, `p`.`title`, `p`.`expectation`, `p`.`current_status`, `p`.`trend`
			ORDER BY
				(SELECT COUNT(*) FROM `thesis_updates` AS `u` WHERE `u`.`pillar_id` = `p`.`id`) DESC,
				`p`.`updated_at` DESC,
				`p`.`id` DESC
		) AS `rn`
	FROM `thesis_pillars` AS `p`
)
DELETE FROM `thesis_pillars`
WHERE `id` IN (SELECT `id` FROM `ranked` WHERE `rn` > 1);
--> statement-breakpoint
ALTER TABLE `thesis_pillars` ADD COLUMN `client_key` TEXT;
--> statement-breakpoint
UPDATE `thesis_pillars` SET `client_key` = lower(hex(randomblob(16))) WHERE `client_key` IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `thesis_pillars_client_key_unique` ON `thesis_pillars` (`thesis_id`, `client_key`);
