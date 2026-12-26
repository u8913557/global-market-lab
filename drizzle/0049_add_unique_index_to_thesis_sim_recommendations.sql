DELETE FROM `thesis_sim_recommendations` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `thesis_sim_recommendations`
	GROUP BY `thesis_id`, `date`, `recommendation`, `basis`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `thesis_sim_recommendations_unique` ON `thesis_sim_recommendations` (`thesis_id`, `date`, `recommendation`, `basis`);
