INSERT INTO `corporate_actions` (`symbol`, `action_date`, `kind`, `ratio`, `cash_amount`, `source`, `note`)
SELECT '00662', '2026-11-17', 'split', 5, NULL, '使用者確認（2026-11-30）', '1 拆 5（每 1 股拆為 5 股），2026-11-17 生效'
WHERE NOT EXISTS (
  SELECT 1 FROM `corporate_actions`
  WHERE `symbol` = '00662' AND `action_date` = '2026-11-17' AND `kind` = 'split'
);
