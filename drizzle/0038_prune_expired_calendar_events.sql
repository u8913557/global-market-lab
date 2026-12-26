-- Retention rule (2026-12-12): past calendar events are kept 7 days
-- for looking back, then deleted. This one-off cleanup removes the
-- events already expired more than 7 days ago (Asia/Taipei = UTC+8;
-- an event's last day is end_date when present, else date). From
-- here on, every calendar refresh prunes by the same rule in
-- doRefreshCalendar, and pruned events are never re-inserted.
DELETE FROM calendar_events
WHERE COALESCE(end_date, date) < date('now', '+8 hours', '-7 days');
