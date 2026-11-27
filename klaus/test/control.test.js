const test = require("node:test");
const assert = require("node:assert/strict");
const { createTools } = require("../src/main/tools");

function fakeComputer(overrides = {}) {
	const log = [];
	let clip = "old clipboard";
	const input = {
		typeText: async (t) => log.push(`type:${t}`),
		pressKeys: async (k) => {
			log.push(`keys:${k}`);
			if (k === "mod+c") clip = overrides.selection ?? "";
			if (k === "mod+v") log.push(`pasted:${clip}`);
			return k;
		},
		click: async (x, y, o) => log.push(`click:${Math.round(x)},${Math.round(y)}:${o.button}:${o.double}`),
		focusApp: async (n) => {
			log.push(`focus:${n}`);
			return `${n} window`;
		},
	};
	const clipboard = {
		readText: () => clip,
		writeText: (t) => {
			clip = t;
		},
	};
	const screen = {
		capture: async () => {
			log.push("capture");
			return { base64: "PNG", width: 1280, height: 720, display: {} };
		},
		toScreenPoint: (x, y) => ({ x: x * 1.5, y: y * 1.5 }),
	};
	const prompts = [];
	const vision = async (prompt, img) => {
		prompts.push({ prompt, img });
		return overrides.visionAnswer ?? "Chrome is open on YouTube.";
	};
	const confirms = [];
	const answers = [...(overrides.answers || [])];
	const tools = createTools({
		getConfig: () => ({ autoApprove: false, confirmInput: overrides.confirmInput ?? true }),
		confirm: async (req) => {
			confirms.push(req);
			return answers.length ? answers.shift() : true;
		},
		input,
		clipboard,
		screen,
		vision,
		releaseFocus: async () => log.push("release"),
		sleep: async () => {},
	});
	return { tools, log, confirms, prompts, clipboard: () => clip };
}

test("type_text asks first, moves Klaus out of the way, then types and presses Enter", async () => {
	const c = fakeComputer();
	const r = await c.tools.run("type_text", { text: "Good morning team", press_enter: true });
	assert.ok(r.ok, r.output);
	assert.equal(c.confirms.length, 1);
	assert.equal(c.confirms[0].allowTask, true);
	assert.deepEqual(c.log, ["release", "type:Good morning team", "keys:enter"]);
});

test("a denied action does nothing", async () => {
	const c = fakeComputer({ answers: [false] });
	const r = await c.tools.run("press_keys", { keys: "alt+f4" });
	assert.match(r.output, /declined/);
	assert.deepEqual(c.log, []);
});

test("'Allow for this task' approves later steps until the next request", async () => {
	const c = fakeComputer({ answers: ["task"] });
	await c.tools.run("type_text", { text: "one" });
	await c.tools.run("press_keys", { keys: "enter" });
	await c.tools.run("click", { x: 10, y: 20 });
	assert.equal(c.confirms.length, 1);
	c.tools.beginTask();
	await c.tools.run("press_keys", { keys: "enter" });
	assert.equal(c.confirms.length, 2);
});

test("typing and clicking skip approval when the user turned that off", async () => {
	const c = fakeComputer({ confirmInput: false });
	await c.tools.run("type_text", { text: "hi" });
	await c.tools.run("press_keys", { keys: "mod+s" });
	assert.equal(c.confirms.length, 0);
	const cmd = await c.tools.run("write_file", { path: "/tmp/klaus-never.txt", content: "x" });
	assert.equal(c.confirms.length, 1, "file changes still ask");
	assert.match(cmd.output, /Saved|declined/);
});

test("long text is pasted, and the user's clipboard is put back", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const c = fakeComputer();
	const long = "x".repeat(500);
	await c.tools.run("type_text", { text: long });
	assert.ok(c.log.includes("keys:mod+v"));
	assert.ok(c.log.includes(`pasted:${long}`));
	t.mock.timers.tick(500);
	assert.equal(c.clipboard(), "old clipboard");
});

test("read_selected_text copies the selection and restores the clipboard", async () => {
	const c = fakeComputer({ selection: "What is the capital of Ghana?" });
	const r = await c.tools.run("read_selected_text", {});
	assert.equal(r.output, "What is the capital of Ghana?");
	assert.equal(c.confirms.length, 0);
	assert.deepEqual(c.log, ["release", "keys:mod+c"]);
	assert.equal(c.clipboard(), "old clipboard");
});

test("read_selected_text says when nothing is selected", async () => {
	const c = fakeComputer({ selection: "" });
	const r = await c.tools.run("read_selected_text", {});
	assert.match(r.output, /Nothing is selected/);
});

test("read_screen captures the screen and passes the question to the vision model", async () => {
	const c = fakeComputer();
	const r = await c.tools.run("read_screen", { question: "Which video is playing?" });
	assert.equal(r.output, "Chrome is open on YouTube.");
	assert.deepEqual(c.log, ["release", "capture"]);
	assert.match(c.prompts[0].prompt, /Which video is playing\?/);
	assert.equal(c.prompts[0].img, "PNG");
});

test("click finds the target on screen and clicks the mapped point", async () => {
	const c = fakeComputer({ visionAnswer: '{"bbox_2d": [600, 340, 680, 380]}' });
	const r = await c.tools.run("click", { target: "the Send button", double: true });
	assert.ok(r.ok, r.output);
	assert.match(c.prompts[0].prompt, /1280x720/);
	assert.ok(c.log.includes("click:960,540:left:true"), c.log.join(" "));
	assert.ok(c.log.indexOf("release") < c.log.indexOf("capture"));
});

test("click reports when the target is not visible", async () => {
	const c = fakeComputer({ visionAnswer: '{"x": null, "y": null}' });
	const r = await c.tools.run("click", { target: "a purple unicorn" });
	assert.match(r.output, /couldn't find/);
	assert.ok(!c.log.some((l) => l.startsWith("click:")));
});

test("focus_app and wait", async () => {
	const c = fakeComputer();
	const r = await c.tools.run("focus_app", { name: "WhatsApp" });
	assert.equal(r.output, "Switched to WhatsApp window.");
	const w = await c.tools.run("wait", { seconds: 100 });
	assert.equal(w.output, "Waited 15 seconds.");
});

test("scroll moves Klaus aside and scrolls", async () => {
	const log = [];
	const { createTools } = require("../src/main/tools");
	const tools = createTools({
		input: { scroll: async (d, n) => log.push(`scroll:${d}:${n}`) },
		releaseFocus: async () => log.push("release"),
	});
	const r = await tools.run("scroll", { direction: "down", amount: 3 });
	assert.equal(r.output, "Scrolled down.");
	assert.deepEqual(log, ["release", "scroll:down:3"]);
});

test("download_file asks, streams to Downloads and names the file from the URL", async () => {
	const os = require("node:os");
	const fs = require("node:fs");
	const path = require("node:path");
	const { createTools } = require("../src/main/tools");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-dl-"));
	const asked = [];
	const tools = createTools({
		getConfig: () => ({}),
		confirm: async (r) => {
			asked.push(r.detail);
			return true;
		},
		fetchImpl: async () => new Response("PDFDATA".repeat(1000), { headers: { "content-length": "7000" } }),
	});
	const r = await tools.run("download_file", { url: "https://example.com/files/My%20Report.pdf", folder: dir });
	assert.ok(r.ok, r.output);
	assert.equal(fs.readFileSync(path.join(dir, "My Report.pdf"), "utf8").length, 7000);
	assert.match(asked[0], /My Report\.pdf/);
	assert.equal(fs.existsSync(path.join(dir, "My Report.pdf.part")), false);
});

test("schedule tools add, list and cancel", async () => {
	const os = require("node:os");
	const fs = require("node:fs");
	const path = require("node:path");
	const { createTools } = require("../src/main/tools");
	const { createScheduler } = require("../src/main/scheduler");
	const scheduler = createScheduler({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "klaus-s-")), run: async () => {} });
	const tools = createTools({ scheduler });
	let r = await tools.run("schedule_task", { instruction: "Read me the naira rate", when: "every weekday at 7am" });
	assert.match(r.output, /Scheduled: #1 "Read me the naira rate" \(every weekday at 07:00\)/);
	r = await tools.run("schedule_task", { instruction: "x", when: "sometime" });
	assert.equal(r.ok, false);
	r = await tools.run("list_scheduled_tasks", {});
	assert.match(r.output, /naira/);
	r = await tools.run("cancel_scheduled_task", { which: "1" });
	assert.match(r.output, /Cancelled #1/);
	r = await tools.run("list_scheduled_tasks", {});
	assert.equal(r.output, "No scheduled tasks.");
});
