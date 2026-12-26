// services/thesis-handler — 胖 handler 下沉（P2）：
// 自架扁平 routes 的 handler 本體逐字搬移至此，route 只留
// description + request schema 引用 + 一行委派（action 名與順序不變）。
import { type Ctx } from "../runtime";
import {
  z,
} from "../runtime";
import * as schema from "../schema";
import {
  and,
  eq,
  notInArray,
} from "drizzle-orm";
import {
  NAME_BY_SYMBOL,
  taipeiNowParts,
} from "../shared-market-runtime";
import {
  recordSimRecommendation,
  thesisDateField,
  thesisWriteResponse,
} from "../fundamentals";

export const saveThesisRequest = z.object({
      symbol: z.string().min(1).max(10),
      statement: z.string().trim().min(1).max(500),
      keyAssumptions: z.string().trim().max(2000).default(""),
      invalidation: z.string().trim().min(1).max(1000),
      invalidationTriggered: z.boolean().default(false),
      invalidationTriggeredDate: thesisDateField.default(null),
      catalysts: z.string().trim().max(2000).default(""),
      confidence: z.enum(["high", "medium", "low"]).default("medium"),
      lastReviewedDate: thesisDateField.default(null),
      nextReviewDate: thesisDateField.default(null),
      pillars: z
        .array(
          z.object({
            id: z.number().int().positive().nullable().default(null),
            // Client-generated identity (crypto.randomUUID() in
            // the editor); null only from legacy payloads, in
            // which case the server generates one before writing.
            clientKey: z.string().trim().max(100).nullable().default(null),
            title: z.string().trim().min(1).max(100),
            expectation: z.string().trim().max(1000).default(""),
            currentStatus: z.string().trim().max(1000).default(""),
            trend: z
              .enum(["on_track", "lagging", "watching"])
              .default("watching"),
          }),
        )
        .max(5)
        .default([]),
      ranges: z
        .array(
          z.object({
            metricKey: z.string().min(1).max(40),
            rangeText: z.string().trim().max(200).default(""),
          }),
        )
        .max(10)
        .default([]),
    });

export async function handleSaveThesis(ctx: Ctx, args: z.infer<typeof saveThesisRequest>): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        // 篩選加入的觀察股 (watchlist_additions) may also hold a
        // thesis — that is the screen flow's stated next step.
        const added = await db
          .select({ code: schema.watchlistAdditions.code })
          .from(schema.watchlistAdditions)
          .where(eq(schema.watchlistAdditions.code, args.symbol))
          .limit(1);
        if (added.length === 0) {
          return { ok: false, message: "只能為觀察名單中的標的建立論點。" };
        }
      }
      const now = new Date();
      const kind = /^00/.test(args.symbol) ? "etf" : "stock";
      const values = {
        symbol: args.symbol,
        kind: kind as "stock" | "etf",
        statement: args.statement,
        keyAssumptions: args.keyAssumptions,
        invalidation: args.invalidation,
        invalidationTriggered: args.invalidationTriggered ? 1 : 0,
        // Triggered with no date given defaults to today
        // (Asia/Taipei); untriggered clears the date.
        invalidationTriggeredDate: args.invalidationTriggered
          ? (args.invalidationTriggeredDate ?? taipeiNowParts().today)
          : null,
        catalysts: args.catalysts,
        confidence: args.confidence,
        lastReviewedDate: args.lastReviewedDate,
        nextReviewDate: args.nextReviewDate,
        updatedAt: now,
        // Reviving a row a failed deleteThesis left marked (the
        // symbol unique index keeps one row per symbol): clear
        // the deletion marker so the saved thesis is visible.
        deletedAt: null,
      };
      // Self-hosted atomicity: snapshot the previous thesis and
      // its children before writing. The Space version cannot use
      // db.transaction and leaves the main row saved when child
      // sync fails; here a double failure restores the snapshot
      // and rethrows, so a rejected replacement retains the old
      // thesis and ranges exactly as the transactional version did.
      const previousThesis = (
        await db
          .select()
          .from(schema.theses)
          .where(eq(schema.theses.symbol, args.symbol))
          .limit(1)
      )[0] ?? null;
      const previousPillars = previousThesis
        ? await db
            .select()
            .from(schema.thesisPillars)
            .where(eq(schema.thesisPillars.thesisId, previousThesis.id))
        : [];
      const previousRanges = previousThesis
        ? await db
            .select()
            .from(schema.thesisMetricRanges)
            .where(eq(schema.thesisMetricRanges.thesisId, previousThesis.id))
        : [];
      // Main row first, as one upsert claiming the theses.symbol
      // unique index (no db.transaction): a concurrent first save
      // for the same symbol updates the claimed row instead of
      // throwing after a select-then-insert race. createdAt is
      // insert-only, so a re-save keeps the original creation time.
      const upserted = await db
        .insert(schema.theses)
        .values({ ...values, createdAt: now })
        .onConflictDoUpdate({
          target: schema.theses.symbol,
          set: values,
        })
        .returning({ id: schema.theses.id });
      const thesisId = upserted[0]?.id ?? null;
      if (thesisId == null) {
        return { ok: false, message: "論點儲存失敗，請再試一次。" };
      }
      const tid = thesisId;
      // Dedupe round-tripped pillar ids and client keys before
      // writing (keep the first): a duplicated id or key would
      // write the same row twice and leave the second copy's
      // fields as the stored pillar.
      const seenPillarIds = new Set<number>();
      const seenPillarClientKeys = new Set<string>();
      const effectivePillars = args.pillars.filter((pillar) => {
        if (pillar.id != null) {
          if (seenPillarIds.has(pillar.id)) return false;
          seenPillarIds.add(pillar.id);
        }
        const clientKey = pillar.clientKey?.trim() ? pillar.clientKey : null;
        if (clientKey != null) {
          if (seenPillarClientKeys.has(clientKey)) return false;
          seenPillarClientKeys.add(clientKey);
        }
        return true;
      });
      // Child sync (pillars + ranges) runs as a retryable unit:
      // pillars claim the (thesis_id, client_key) unique index
      // (migration 0051) by upsert, so a blind re-send of the
      // same payload — pillar id still null — updates the row
      // the first send inserted instead of duplicating it.
      // Legacy payloads without a client key fall back to the
      // id-based update, with ids inserted by a failed first
      // attempt remembered by position so the retry updates
      // those rows instead of inserting duplicates; a key the
      // server generates for such a pillar is likewise
      // remembered by position, never stored as NULL. Ranges
      // upsert on their unique key and removed rows are deleted
      // last, so the whole sync is idempotent under this retry
      // — and under a manual re-save from a reloaded editor,
      // whose pillar ids and client keys round-trip.
      const insertedPillarIdByIndex = new Map<number, number>();
      const generatedClientKeyByIndex = new Map<number, string>();
      const syncThesisChildren = async (): Promise<void> => {

      // Pillars: upsert the ones carrying a client key on
      // (thesis_id, client_key); legacy pillars without a key
      // update by round-tripped id (or the id a failed first
      // sync attempt already inserted) and get a server-
      // generated key when their row has none. Removed pillars
      // are deleted last (their update-log entries fall back to
      // the whole thesis, never deleted).
      const oldPillars = await db
        .select()
        .from(schema.thesisPillars)
        .where(eq(schema.thesisPillars.thesisId, tid));
      const oldById = new Map(oldPillars.map((p) => [p.id, p]));
      const keptIds = new Set<number>();
      for (let i = 0; i < effectivePillars.length; i++) {
        const p = effectivePillars[i];
        if (!p) continue;
        const pValues = {
          thesisId: tid,
          sortOrder: i,
          title: p.title,
          expectation: p.expectation,
          currentStatus: p.currentStatus,
          trend: p.trend,
          updatedAt: now,
        };
        const payloadClientKey = p.clientKey?.trim() ? p.clientKey : null;
        if (payloadClientKey != null) {
          const upsertedPillar = await db
            .insert(schema.thesisPillars)
            .values({
              ...pValues,
              clientKey: payloadClientKey,
              createdAt: now,
            })
            .onConflictDoUpdate({
              target: [
                schema.thesisPillars.thesisId,
                schema.thesisPillars.clientKey,
              ],
              set: pValues,
            })
            .returning({ id: schema.thesisPillars.id });
          const upsertedId = upsertedPillar[0]?.id;
          if (upsertedId != null) keptIds.add(upsertedId);
          continue;
        }
        // Legacy path (no client key in the payload): never
        // store NULL — reuse the stored row's key when there is
        // one, otherwise generate a key once per position so a
        // retry of this sync writes the same identity.
        let generatedClientKey = generatedClientKeyByIndex.get(i);
        if (generatedClientKey == null) {
          generatedClientKey = crypto.randomUUID();
          generatedClientKeyByIndex.set(i, generatedClientKey);
        }
        const existingPillarId =
          p.id != null && oldById.has(p.id)
            ? p.id
            : (insertedPillarIdByIndex.get(i) ?? null);
        if (existingPillarId != null) {
          keptIds.add(existingPillarId);
          await db
            .update(schema.thesisPillars)
            .set({
              ...pValues,
              clientKey:
                oldById.get(existingPillarId)?.clientKey ??
                generatedClientKey,
            })
            .where(eq(schema.thesisPillars.id, existingPillarId));
        } else {
          const insertedPillar = await db
            .insert(schema.thesisPillars)
            .values({
              ...pValues,
              clientKey: generatedClientKey,
              createdAt: now,
            })
            .returning({ id: schema.thesisPillars.id });
          const insertedId = insertedPillar[0]?.id;
          if (insertedId != null) {
            insertedPillarIdByIndex.set(i, insertedId);
            keptIds.add(insertedId);
          }
        }
      }
      for (const old of oldPillars) {
        if (keptIds.has(old.id)) continue;
        await db
          .update(schema.thesisUpdates)
          .set({ pillarId: null })
          .where(eq(schema.thesisUpdates.pillarId, old.id));
        await db
          .delete(schema.thesisPillars)
          .where(eq(schema.thesisPillars.id, old.id));
      }

      // Metric 觀察區間： replace the set wholesale (empty text
      // rows are dropped, so clearing a range removes it). Dedupe
      // by metricKey first (last entry wins, including an empty
      // one that clears the range): the unique index on
      // (thesis_id, metric_key) would otherwise reject a bulk
      // insert carrying duplicates. Upsert the new set before
      // deleting anything — never delete-then-insert, which lost
      // every stored range when the insert failed — then remove
      // only the keys the request no longer carries.
      const rangeByKey = new Map<string, string>();
      for (const r of args.ranges) rangeByKey.set(r.metricKey, r.rangeText);
      const rangeRows = [...rangeByKey.entries()].filter(
        ([, rangeText]) => rangeText.length > 0,
      );
      for (const [metricKey, rangeText] of rangeRows) {
        await db
          .insert(schema.thesisMetricRanges)
          .values({ thesisId: tid, metricKey, rangeText, updatedAt: now })
          .onConflictDoUpdate({
            target: [
              schema.thesisMetricRanges.thesisId,
              schema.thesisMetricRanges.metricKey,
            ],
            set: { rangeText, updatedAt: now },
          });
      }
      if (rangeRows.length > 0) {
        await db
          .delete(schema.thesisMetricRanges)
          .where(
            and(
              eq(schema.thesisMetricRanges.thesisId, tid),
              notInArray(
                schema.thesisMetricRanges.metricKey,
                rangeRows.map(([metricKey]) => metricKey),
              ),
            ),
          );
      } else {
        await db
          .delete(schema.thesisMetricRanges)
          .where(eq(schema.thesisMetricRanges.thesisId, tid));
      }
      };
      try {
        await syncThesisChildren();
      } catch (firstErr) {
        try {
          await syncThesisChildren();
        } catch {
          // Restore the pre-save snapshot (diff-based, so rows
          // the failed sync never touched are not rewritten),
          // then surface the failure instead of reporting a
          // partial save.
          const restoreChildren = async <
            T extends { id: number },
          >(
            table: typeof schema.thesisPillars | typeof schema.thesisMetricRanges,
            previous: T[],
          ): Promise<void> => {
            const current = (await db
              .select()
              .from(table)
              .where(eq(table.thesisId, tid))) as T[];
            const previousById = new Map(previous.map((r) => [r.id, r]));
            for (const row of current) {
              if (!previousById.has(row.id)) {
                await db.delete(table).where(eq(table.id, row.id));
              }
            }
            const currentById = new Map(current.map((r) => [r.id, r]));
            for (const row of previous) {
              const cur = currentById.get(row.id);
              if (!cur) {
                await db.insert(table).values(row as never);
              } else if (JSON.stringify(cur) !== JSON.stringify(row)) {
                await db
                  .update(table)
                  .set(row as never)
                  .where(eq(table.id, row.id));
              }
            }
          };
          await restoreChildren(schema.thesisPillars, previousPillars);
          await restoreChildren(schema.thesisMetricRanges, previousRanges);
          if (previousThesis) {
            await db
              .update(schema.theses)
              .set(previousThesis)
              .where(eq(schema.theses.id, tid));
          } else {
            await db.delete(schema.theses).where(eq(schema.theses.id, tid));
          }
          ctx.invalidateQueries();
          throw firstErr;
        }
      }
      // 模擬交易建議 follows the scorecard: recompute from the
      // just-saved pillars and append to history when changed.
      // This append is the log half of the save: retry it once,
      // and if it still fails say so explicitly instead of
      // reporting a clean save — recordSimRecommendation dedupes
      // on the latest basis, so a manual re-save appends the
      // missing row without duplicating history.
      const recommendationArgs = [
        ctx,
        kind === "etf",
        {
          id: tid,
          symbol: args.symbol,
          invalidation: values.invalidation,
          invalidationTriggered: values.invalidationTriggered,
          invalidationTriggeredDate: values.invalidationTriggeredDate,
          lastReviewedDate: values.lastReviewedDate,
          updatedAt: now,
        },
        effectivePillars,
      ] as const;
      try {
        await recordSimRecommendation(...recommendationArgs);
      } catch (firstErr) {
        try {
          await recordSimRecommendation(...recommendationArgs);
        } catch {
          ctx.invalidateQueries();
          return {
            ok: false,
            message: `論點已儲存，但模擬交易建議紀錄寫入失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}）；再次按儲存即可補齊建議紀錄。`,
          };
        }
      }
      ctx.invalidateQueries();
      return { ok: true, message: "論點已儲存" };
    }

export const deleteThesisRequest = z.object({ symbol: z.string().min(1).max(10) });

export async function handleDeleteThesis(ctx: Ctx, args: z.infer<typeof deleteThesisRequest>): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.theses)
        .where(eq(schema.theses.symbol, args.symbol))
        .limit(1);
      const thesis = rows[0];
      if (!thesis) return { ok: false, message: "這檔尚無論點可刪除。" };
      // No db.transaction wraps the deletes, so deletion runs in
      // stages （方案 B): stage 0 stamps deleted_at, which makes
      // readers (deleted_at IS NULL) stop showing the thesis at
      // once; children are then deleted in dependency order and
      // the theses row LAST, so a failure midway leaves a marked
      // parent row as the progress marker. This lookup above
      // deliberately does NOT filter deleted_at, so re-running
      // deleteThesis finds the marked row and resumes exactly
      // where it stopped — deleting already-gone children is a
      // no-op. If stage 0 itself fails, nothing has been deleted
      // and the error is reported as-is. Each stage is retried
      // once before reporting, and the failure message names the
      // stage that stopped.
      const stages: Array<{ label: string; run: () => Promise<unknown> }> = [
        {
          label: "刪除標記",
          run: () =>
            db
              .update(schema.theses)
              .set({ deletedAt: new Date() })
              .where(eq(schema.theses.id, thesis.id)),
        },
        {
          label: "更新紀錄",
          run: () =>
            db
              .delete(schema.thesisUpdates)
              .where(eq(schema.thesisUpdates.thesisId, thesis.id)),
        },
        {
          label: "支柱",
          run: () =>
            db
              .delete(schema.thesisPillars)
              .where(eq(schema.thesisPillars.thesisId, thesis.id)),
        },
        {
          label: "觀察區間",
          run: () =>
            db
              .delete(schema.thesisMetricRanges)
              .where(eq(schema.thesisMetricRanges.thesisId, thesis.id)),
        },
        {
          label: "模擬交易建議紀錄",
          run: () =>
            db
              .delete(schema.thesisSimRecommendations)
              .where(
                eq(schema.thesisSimRecommendations.thesisId, thesis.id),
              ),
        },
        {
          label: "論點主文",
          run: () =>
            db.delete(schema.theses).where(eq(schema.theses.id, thesis.id)),
        },
      ];
      for (const stage of stages) {
        try {
          await stage.run();
        } catch (firstErr) {
          try {
            await stage.run();
          } catch {
            ctx.invalidateQueries();
            return {
              ok: false,
              message: `論點刪除在「${stage.label}」階段失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}），刪除尚未完成；論點主文仍保留，再次執行刪除即可從未完成處續刪，不會留下無主的子資料。`,
            };
          }
        }
      }
      ctx.invalidateQueries();
      return { ok: true, message: "論點已刪除" };
    }
