const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createScheduler, parseWhen } = require("../src/main/scheduler");

// Wednesday 2026-11-25, 10:00 local time
const NOW = new Date(2026, 10, 25, 10, 0, 0).getTime();
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m, 0).getTime();

test("relative times", () => {
	assert.equal(parseWhen("in 20 minutes", NOW).next, NOW + 20 * 60000);
	assert.equal(parseWhen("in an hour", NOW).next, NOW + 3600000);
	assert.equal(parseWhen("in half an hour", NOW).next, NOW + 1800000);
	assert.equal(parseWhen("in 2 days", NOW).next, NOW + 2 * 86400000);
	assert.equal(parseWhen("in 90 secs", NOW).next, NOW + 90000);
	assert.equal(parseWhen("in 20 minutes", NOW).repeat, null);
});

test("clock times today, tomorrow and tonight", () => {
	assert.equal(parseWhen("at 7pm", NOW).next, at(25, 19));
	assert.equal(parseWhen("7:30 pm", NOW).next, at(25, 19, 30));
	assert.equal(parseWhen("at 9", NOW).next, at(26, 9), "9am already passed, so tomorrow");
	assert.equal(parseWhen("tomorrow at 9", NOW).next, at(26, 9));
	assert.equal(parseWhen("tonight at 9", NOW).next, at(25, 21));
	assert.equal(parseWhen("at noon", NOW).next, at(25, 12));
	assert.equal(parseWhen("12am", NOW).next, at(26, 0));
});

test("repeating schedules", () => {
	const daily = parseWhen("every day at 8:30", NOW);
	assert.equal(daily.next, at(26, 8, 30));
	assert.deepEqual(daily.repeat, { time: { h: 8, min: 30 }, weekdays: null });
	assert.equal(parseWhen("every morning", NOW).next, at(26, 8));
	assert.equal(parseWhen("every weekday at 7am", NOW).next, at(26, 7));
	assert.equal(parseWhen("every monday at 10", NOW).next, at(30, 10));
	assert.equal(parseWhen("every friday at 5pm", NOW).next, at(27, 17));
	assert.equal(parseWhen("every weekend at 9", NOW).next, at(28, 9));
	const hourly = parseWhen("every 2 hours", NOW);
	assert.equal(hourly.next, NOW + 7200000);
	assert.equal(hourly.repeat.everyMs, 7200000);
	assert.equal(parseWhen("every hour", NOW).repeat.everyMs, 3600000);
});

test("nonsense and past times are refused", () => {
	assert.equal(parseWhen("whenever you like", NOW), null);
	assert.equal(parseWhen("at 25:00", NOW), null);
	assert.equal(parseWhen("every 30 seconds", NOW), null);
	assert.equal(parseWhen("2020-01-01T10:00:00", NOW), null);
	assert.equal(parseWhen("", NOW), null);
});

test("scheduler runs due tasks, repeats daily ones and survives a restart", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-sched-"));
	let now = NOW;
	const ran = [];
	const make = () => createScheduler({ dir, now: () => now, run: async (t) => ran.push(t.instruction) });
	const s = make();
	s.add("Read me the news", "every day at 8:00");
	s.add("Check the gold price", "in 30 minutes");
	assert.match(s.describe(s.list()[0]), /#2 "Check the gold price" \(once, in 30 minutes\)/);

	await s.tick();
	assert.deepEqual(ran, []);

	now = NOW + 31 * 60000;
	await s.tick();
	assert.deepEqual(ran, ["Check the gold price"]);
	assert.equal(s.list().length, 1, "one-off task removed after running");

	const restarted = make();
	assert.equal(restarted.list()[0].instruction, "Read me the news");
	now = at(26, 8, 0);
	await restarted.tick();
	assert.deepEqual(ran, ["Check the gold price", "Read me the news"]);
	assert.equal(restarted.list()[0].next, at(27, 8, 0), "daily task moves to the next morning");
});

test("scheduler waits while Klaus is busy, and tasks can be cancelled", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-sched-"));
	let busy = true;
	let now = NOW;
	const ran = [];
	const s = createScheduler({ dir, now: () => now, isBusy: () => busy, run: async (t) => ran.push(t.id) });
	s.add("a", "in 5 minutes");
	s.add("Water the plants", "in 10 minutes");
	now = NOW + 3600000;
	await s.tick();
	assert.deepEqual(ran, []);
	busy = false;
	assert.equal(s.remove("plants").instruction, "Water the plants");
	assert.equal(s.remove("#99"), null);
	await s.tick();
	assert.deepEqual(ran, [1]);
	assert.throws(() => s.add("x", "someday"), /couldn't understand/);
});
