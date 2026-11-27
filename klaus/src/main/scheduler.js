const path = require("node:path");
const { readJson, writeJson } = require("./config");

const UNIT_MS = { second: 1000, minute: 60000, hour: 3600000, day: 86400000, week: 604800000 };
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function parseTime(text) {
	const m = String(text)
		.trim()
		.toLowerCase()
		.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/);
	if (!m) {
		if (/^(noon|midday)$/i.test(text.trim())) return { h: 12, min: 0 };
		if (/^midnight$/i.test(text.trim())) return { h: 0, min: 0 };
		return null;
	}
	let h = Number(m[1]);
	const min = Number(m[2] || 0);
	const ampm = (m[3] || "").replace(/\./g, "");
	if (ampm === "pm" && h < 12) h += 12;
	if (ampm === "am" && h === 12) h = 0;
	if (h > 23 || min > 59) return null;
	return { h, min };
}

function atTime(base, { h, min }, dayOffset = 0) {
	const d = new Date(base);
	d.setDate(d.getDate() + dayOffset);
	d.setHours(h, min, 0, 0);
	return d.getTime();
}

function nextDaily(now, time, weekdays) {
	for (let i = 0; i < 8; i++) {
		const t = atTime(now, time, i);
		if (t <= now) continue;
		if (weekdays && !weekdays.includes(new Date(t).getDay())) continue;
		return t;
	}
	return null;
}

const pad = (n) => String(n).padStart(2, "0");

// Understands the ways people say when: "in 20 minutes", "at 7pm", "tomorrow at 9", "every day at 8:30",
// "every weekday at 7", "every monday at 10", "every 2 hours", or an ISO date.
function parseWhen(input, now = Date.now()) {
	const s = String(input || "")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/^(on |at )?/, (m) => (m === "on " ? "" : m));
	if (!s) return null;

	let m = s.match(/^in (\d+(?:\.\d+)?|an?|one|half an?) ?(second|sec|minute|min|hour|hr|day|week)s?$/);
	if (m) {
		const n = m[1] === "a" || m[1] === "an" || m[1] === "one" ? 1 : m[1].startsWith("half") ? 0.5 : Number(m[1]);
		const unit = { sec: "second", min: "minute", hr: "hour" }[m[2]] || m[2];
		return { next: now + n * UNIT_MS[unit], repeat: null, label: `once, in ${n} ${unit}${n === 1 ? "" : "s"}` };
	}

	m = s.match(/^every (\d+)? ?(minute|min|hour|hr|day|week)s?$/);
	if (m) {
		const n = Number(m[1] || 1);
		const unit = { min: "minute", hr: "hour" }[m[2]] || m[2];
		const everyMs = n * UNIT_MS[unit];
		if (everyMs < UNIT_MS.minute) return null;
		return { next: now + everyMs, repeat: { everyMs }, label: `every ${n === 1 ? "" : `${n} `}${unit}${n === 1 ? "" : "s"}` };
	}

	m = s.match(/^every (day|morning|evening|night|weekday|weekend|sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?(?: at (.+))?$/);
	if (m) {
		const defaults = { morning: "8:00", evening: "18:00", night: "21:00" };
		const time = parseTime(m[2] || defaults[m[1]] || "9:00");
		if (!time) return null;
		let weekdays = null;
		if (m[1] === "weekday") weekdays = [1, 2, 3, 4, 5];
		else if (m[1] === "weekend") weekdays = [0, 6];
		else if (WEEKDAYS.includes(m[1])) weekdays = [WEEKDAYS.indexOf(m[1])];
		const daysLabel = weekdays ? (m[1] === "weekday" || m[1] === "weekend" ? `${m[1]}` : m[1]) : "day";
		return {
			next: nextDaily(now, time, weekdays),
			repeat: { time, weekdays },
			label: `every ${daysLabel} at ${pad(time.h)}:${pad(time.min)}`,
		};
	}

	m = s.match(/^(?:(today|tomorrow|tonight) )?(?:at )?([\d:.apm\s]+|noon|midday|midnight)(?: (today|tomorrow|tonight))?$/);
	if (m) {
		const day = m[1] || m[3] || "";
		const time = parseTime(m[2]);
		if (!time) return null;
		if (day === "tonight" && time.h < 12) time.h += 12;
		let next = atTime(now, time, day === "tomorrow" ? 1 : 0);
		if (!day && next <= now) next = atTime(now, time, 1);
		if (next <= now) return null;
		return { next, repeat: null, label: `once, at ${pad(time.h)}:${pad(time.min)}${day === "tomorrow" ? " tomorrow" : ""}` };
	}

	m = s.match(/^(?:tomorrow|today)$/);
	if (m) return null;

	const iso = Date.parse(input);
	if (Number.isFinite(iso) && iso > now) return { next: iso, repeat: null, label: `once, on ${new Date(iso).toLocaleString()}` };
	return null;
}

function createScheduler({ dir, run, isBusy = () => false, now = () => Date.now(), tickMs = 15000 }) {
	const file = path.join(dir, "schedule.json");
	let tasks = readJson(file, []);
	let seq = tasks.reduce((n, t) => Math.max(n, t.id), 0);
	let timer = null;
	let running = false;

	const save = () => writeJson(file, tasks);

	function describe(t) {
		const when = new Date(t.next).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
		return `#${t.id} "${t.instruction}" (${t.label}), next run ${when}`;
	}

	function add(instruction, when) {
		const text = String(instruction || "").trim();
		if (!text) throw new Error("Say what to do");
		const parsed = parseWhen(when, now());
		if (!parsed || !parsed.next) {
			throw new Error(`I couldn't understand the time "${when}". Try "in 20 minutes", "at 7pm", "tomorrow at 9", "every day at 8:00", "every weekday at 7am" or "every 2 hours".`);
		}
		const task = { id: ++seq, instruction: text, ...parsed, created: now() };
		tasks.push(task);
		save();
		return task;
	}

	function remove(idOrText) {
		const n = Number(String(idOrText).replace(/^#/, ""));
		let i = Number.isInteger(n) ? tasks.findIndex((t) => t.id === n) : -1;
		if (i < 0) {
			const needle = String(idOrText || "").toLowerCase();
			i = tasks.findIndex((t) => needle && t.instruction.toLowerCase().includes(needle));
		}
		if (i < 0) return null;
		const [gone] = tasks.splice(i, 1);
		save();
		return gone;
	}

	function advance(task) {
		const t = now();
		if (!task.repeat) return null;
		if (task.repeat.everyMs) {
			let next = task.next + task.repeat.everyMs;
			while (next <= t) next += task.repeat.everyMs;
			return next;
		}
		return nextDaily(t, task.repeat.time, task.repeat.weekdays);
	}

	async function tick() {
		if (running || isBusy()) return;
		const due = tasks.filter((t) => t.next <= now()).sort((a, b) => a.next - b.next)[0];
		if (!due) return;
		running = true;
		try {
			const next = advance(due);
			if (next) due.next = next;
			else tasks = tasks.filter((t) => t !== due);
			save();
			await run(due);
		} finally {
			running = false;
		}
	}

	return {
		add,
		remove,
		list: () => tasks.slice().sort((a, b) => a.next - b.next),
		describe,
		tick,
		start() {
			if (!timer) timer = setInterval(() => tick().catch(() => {}), tickMs);
			setTimeout(() => tick().catch(() => {}), 2000);
		},
		stop() {
			clearInterval(timer);
			timer = null;
		},
	};
}

module.exports = { createScheduler, parseWhen, parseTime };
