import { strict as assert } from "node:assert";
import { test } from "node:test";
import { countsOf, DAY, forecast, HOUR, importReading, meterPercent, parseMeters, timeline, track, updatePlan, yearActivity, zero, type Plan } from "../model.ts";

const now = Date.UTC(2026, 8, 11, 18, 30);
const plan: Plan = { id: "test", name: "Claude", kind: "plan", resets: now + 3 * DAY, samples: [] };

test("computes a weekly forecast and projects an earlier exhaustion date", () => {
  const first = updatePlan(undefined, plan, { at: now - DAY, percent: 50 });
  const normal = updatePlan(first, plan, { at: now, percent: 55 });
  const fast = updatePlan(first, plan, { at: now, percent: 75 });
  assert.deepEqual(forecast(normal, now), { kind: "end", stage: "24h+ trend", percent: 70 });
  assert.deepEqual(forecast(fast, now), { kind: "runout", stage: "24h+ trend", at: now + DAY });
  assert.equal(forecast(fast, now + 3 * DAY), undefined);
});

test("does not reuse history across resets, extrapolate stale samples, or divide by zero", () => {
  const old = updatePlan(undefined, plan, { at: now - HOUR, percent: 50 });
  assert.equal(forecast(updatePlan(old, plan, { at: now, percent: 40 }), now), undefined);
  const nextPlan = { ...plan, resets: plan.resets + 7 * DAY };
  const fresh = updatePlan(old, nextPlan, { at: now, percent: 6 });
  assert.equal(fresh.samples.length, 1);
  assert.equal(forecast(fresh, now), undefined);
  assert.equal(parseMeters([{ id: "api", name: "API", kind: "api", spent: 0, budget: 0, at: now }]), undefined);
  assert.equal(meterPercent({ id: "api", name: "API", kind: "api", spent: 20, budget: 10, at: now }), 200);
});

test("rolling range includes only the requested period and preserves cache and reported totals", () => {
  const tracker = track("24 hours", now);
  const usage = countsOf({ input: 1, output: 2, cacheRead: 300, cacheWrite: 40, totalTokens: 343, cost: { total: 0.4 } });
  tracker.record(now - DAY, usage);
  tracker.record(now - DAY + 1, usage);
  tracker.record(now, usage);
  tracker.record(now + 1, usage);
  const report = tracker.report();
  assert.deepEqual(report.counts, { input: 2, output: 4, cacheRead: 600, cacheWrite: 80, total: 686, cost: 0.8 });
  assert.equal(report.buckets.length, 2);
  assert.equal(timeline("24 hours", now, [report]).length, 25);
  assert.deepEqual(track("7 days", now).report().counts, zero());
});

test("all time chart caps display at 24 months without trimming totals", () => {
  const tracker = track("All time", now);
  tracker.record(Date.UTC(2020, 1, 1), { ...zero(), total: 100 });
  tracker.record(now, { ...zero(), total: 1 });
  const report = tracker.report();
  assert.equal(report.counts.total, 101);
  assert.equal(timeline("All time", now, [report]).length, 24);
});

test("probe imports accumulate only newer readings with the same label and kind", () => {
  const reading = { version: 1, kind: "plan", name: "Claude", at: now - DAY, resets: plan.resets, percent: 50 };
  const first = importReading([], reading, now, "one")!;
  assert.equal(importReading(first, reading, now, "two"), undefined);
  const next = importReading(first, { ...reading, at: now, percent: 55 }, now, "two")!;
  assert.equal(next.length, 1);
  assert.equal(next[0]?.id, "one");
  assert.deepEqual(forecast(next[0] as Plan, now), { kind: "end", stage: "24h+ trend", percent: 70 });
  assert.equal(importReading(first, { ...reading, resets: now - 1 }, now, "two"), undefined);
});

test("separates models by provider and aggregates repeated calls", () => {
  const tracker = track("7 days", now);
  const counts = { ...zero(), total: 25, input: 20, output: 5, cost: 0.2 };
  tracker.record(now, counts, "a", "model");
  tracker.record(now, counts, "a", "model");
  tracker.record(now, counts, "b", "model");
  tracker.record(now - DAY * 8, counts, "b", "excluded");
  const { models, days } = tracker.report();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.counts.total, 50);
  assert.equal(models[0]?.buckets[0]?.counts.cost, 0.4);
  assert.equal(models[1]?.counts.output, 5);
  assert.equal(days.length, 2);
});

test("activity rolls by whole UTC months independently of the session range", () => {
  const start = Date.UTC(2025, 9, 1);
  const tracker = track("24 hours", now);
  for (const at of [start - 1, start, now]) tracker.record(at, { ...zero(), total: 5 });
  const report = tracker.report();
  assert.equal(report.counts.total, 5);
  assert.deepEqual(report.days.map(d => d.at), [start, Date.UTC(2026, 8, 11)]);
  const activity = yearActivity(now, [report]);
  assert.equal(activity.days[0]?.at, start);
  assert.equal(activity.days.at(-1)?.at, Date.UTC(2026, 8, 30));
  assert.equal(activity.elapsed, 346);
  assert.equal(activity.active, 2);
  const next = yearActivity(Date.UTC(2026, 9, 1), [report]);
  assert.equal(next.start, Date.UTC(2025, 10, 1));
  assert.equal(next.active, 1);
});

test("year stats merge sessions by UTC day, count leap days and exclude future dates", async () => {
  const jan = Date.UTC(2024, 0, 1);
  const feb = Date.UTC(2024, 1, 29);
  const activity = yearActivity(feb, [
    { days: [{ at: jan, tokens: 8 }, { at: feb, tokens: 4 }, { at: feb + DAY, tokens: 20 }] },
    { days: [{ at: feb, tokens: 7 }, { at: feb - DAY, tokens: 2 }] },
  ]);
  assert.equal(activity.days.length, 366);
  assert.equal(activity.start, Date.UTC(2023, 2, 1));
  assert.equal(activity.elapsed, 366);
  assert.equal(activity.active, 3);
  assert.equal(activity.longest, 2);
  assert.deepEqual(activity.busiest, { at: feb, tokens: 11 });
});

test("earlier weeks use completed Monday–Sunday weeks, including across the year boundary", async () => {
  const monday = Date.UTC(2024, 0, 1);
  const activity = yearActivity(monday, [{ days: [{ at: monday - DAY, tokens: 9 }, { at: monday, tokens: 2 }] }]);
  assert.equal(activity.active, 2);
  assert.equal(activity.longest, 2);
  assert.deepEqual(activity.weeks.at(-1), { at: monday - 7 * DAY, tokens: 9 });
});

test("provider marks recognize aliases and preserve probe IDs for custom labels", async () => {
  const { providerAlias } = await import("../model.ts");
  assert.equal(providerAlias("Claude Pro/Max"), "anthropic");
  assert.equal(providerAlias("claude-sonnet-4"), "anthropic");
  assert.equal(providerAlias("GPT-5-Codex"), "openai-codex");
  assert.equal(providerAlias("My budget"), undefined);
  const meters = importReading([], { version: 1, name: "Work", provider: "openrouter", kind: "api", at: now, spent: 1, budget: 10 }, now, "one");
  assert.equal(meters?.[0]?.provider, "openrouter");
});

test("all-time ledger replaces message totals without inventing dates for extra spend", async () => {
  const { withModelLedger } = await import("../model.ts");
  const tracker = track("All time", now);
  tracker.record(now, { ...zero(), input: 25, total: 25 }, "a", "b/c");
  const usage = { input: 30, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 31, cost: { total: 0.5 } };
  const report = withModelLedger(tracker.report(), { "a/b/c": usage, "other/model": usage });
  assert.equal(report.counts.total, 62);
  assert.equal(report.counts.cost, 1);
  assert.equal(report.models[0]?.model, "b/c");
  assert.equal(report.models[0]?.buckets[0]?.counts.total, 25);
  assert.deepEqual(report.models[1]?.buckets, []);
  assert.equal(report.days[0]?.tokens, 25);
});

test("weekly pace starts with one reading and never drifts between polls", () => {
  const single = updatePlan(undefined, plan, { at: now, percent: 40 });
  const estimate = { kind: "end", stage: "Weekly pace", percent: 70 };
  assert.deepEqual(forecast(single, now), estimate);
  assert.deepEqual(forecast(single, now + HOUR), estimate);
  assert.deepEqual(forecast(updatePlan(undefined, plan, { at: now, percent: 80 }), now),
    { kind: "runout", stage: "Weekly pace", at: now + DAY });
  assert.equal(forecast(single, now + 2 * DAY + 1), undefined);
  assert.equal(forecast(single, now - 1), undefined);
  assert.equal(forecast({ ...single, resets: now + 7 * DAY }, now), undefined);
  assert.deepEqual(forecast(updatePlan(undefined, plan, { at: now, percent: 100 }), now), { kind: "exhausted" });
});

test("observed span, not poll count, determines the blend and label", () => {
  const result = (span: number) => forecast({ ...plan, samples: [{ at: now - span, percent: 39 }, { at: now, percent: 40 }] }, now);
  assert.deepEqual(result(HOUR / 2 - 1), { kind: "end", stage: "Weekly pace", percent: 70 });
  assert.deepEqual(result(HOUR / 2), { kind: "end", stage: "Preliminary", percent: 80 });
  assert.deepEqual(result(2 * HOUR), { kind: "end", stage: "Early estimate", percent: 72 });
  assert.deepEqual(result(6 * HOUR), { kind: "end", stage: "Observed pace", percent: 52 });
  assert.deepEqual(result(DAY), { kind: "end", stage: "24h+ trend", percent: 43 });
});
