const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createTools, calculate, expandPath, htmlToText, parseDuckDuckGo, looksLikeUrl } = require("../src/main/tools");
const { createMemory } = require("../src/main/memory");

function tmp() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "klaus-tools-"));
}

test("calculate handles operators, powers and maths functions", () => {
	assert.equal(calculate("2 + 3 * 4"), 14);
	assert.equal(calculate("2^10"), 1024);
	assert.equal(calculate("sqrt(16) + abs(-2)"), 6);
	assert.ok(Math.abs(calculate("sin(pi/2)") - 1) < 1e-9);
	assert.equal(calculate("(1500*0.075)"), 112.5);
});

test("calculate rejects anything that is not maths", () => {
	assert.throws(() => calculate("process.exit()"));
	assert.throws(() => calculate("require('fs')"));
	assert.throws(() => calculate("constructor"));
	assert.throws(() => calculate(""));
});

test("expandPath resolves ~ and relative paths against home", () => {
	assert.equal(expandPath("~"), os.homedir());
	assert.equal(expandPath("~/Desktop"), path.join(os.homedir(), "Desktop"));
	assert.equal(expandPath("Documents/a.txt"), path.join(os.homedir(), "Documents", "a.txt"));
	assert.equal(expandPath('"/tmp/x"'), path.normalize("/tmp/x"));
});

test("file tools write, read, list and find", async () => {
	const dir = tmp();
	const tools = createTools({ getConfig: () => ({ autoApprove: true }) });
	const file = path.join(dir, "notes", "todo.txt");

	let r = await tools.run("write_file", { path: file, content: "buy bread\n" });
	assert.ok(r.ok, r.output);
	r = await tools.run("write_file", { path: file, content: "call mum\n", append: true });
	assert.ok(r.ok);
	r = await tools.run("read_file", { path: file });
	assert.equal(r.output, "buy bread\ncall mum\n");
	r = await tools.run("list_folder", { path: path.join(dir, "notes") });
	assert.match(r.output, /todo\.txt \(\d+ B\)/);
	r = await tools.run("find_files", { name: "TODO", folder: dir });
	assert.match(r.output, /todo\.txt/);
});

test("write_file asks first and does nothing when denied", async () => {
	const dir = tmp();
	let asked = 0;
	const tools = createTools({
		getConfig: () => ({ autoApprove: false }),
		confirm: async () => {
			asked++;
			return false;
		},
	});
	const file = path.join(dir, "x.txt");
	const r = await tools.run("write_file", { path: file, content: "hi" });
	assert.equal(asked, 1);
	assert.match(r.output, /declined/);
	assert.equal(fs.existsSync(file), false);
});

test("read_file refuses binary files", async () => {
	const dir = tmp();
	const file = path.join(dir, "b.bin");
	fs.writeFileSync(file, Buffer.from([1, 0, 2, 3]));
	const r = await createTools().run("read_file", { path: file });
	assert.equal(r.ok, false);
	assert.match(r.output, /binary/);
});

test("run_command runs approved commands and reports output", async () => {
	const tools = createTools({ getConfig: () => ({ autoApprove: true }) });
	const r = await tools.run("run_command", { command: process.platform === "win32" ? "Write-Output hello" : "echo hello" });
	assert.ok(r.ok);
	assert.match(r.output, /exit code: 0/);
	assert.match(r.output, /hello/);
});

test("open sends URLs and paths to the system opener", async () => {
	const opened = [];
	const asked = [];
	const tools = createTools({
		confirm: async (r) => {
			asked.push(r.detail);
			return true;
		},
		opener: {
			openExternal: async (u) => opened.push(u),
			openPath: async (p) => {
				opened.push(p);
				return "";
			},
		},
	});
	await tools.run("open", { target: "youtube.com" });
	await tools.run("open", { target: os.tmpdir() });
	assert.deepEqual(opened, ["https://youtube.com", os.tmpdir()]);
	assert.deepEqual(asked, ["youtube.com", os.tmpdir()]);
	const denied = createTools({ confirm: async () => false, opener: { openExternal: async (u) => opened.push(u) } });
	const r = await denied.run("open", { target: "spotify.com" });
	assert.match(r.output, /declined/);
	assert.equal(opened.length, 2);
	assert.ok(looksLikeUrl("www.google.com"));
	assert.ok(!looksLikeUrl("Spotify"));
});

test("memory tools remember and forget", async () => {
	const memory = createMemory(tmp());
	const tools = createTools({ memory });
	await tools.run("remember", { fact: "Works at Microsystems" });
	await tools.run("remember", { fact: "works at microsystems" });
	assert.deepEqual(memory.facts(), ["Works at Microsystems"]);
	const r = await tools.run("forget", { which: "1" });
	assert.match(r.output, /Forgot/);
	assert.deepEqual(memory.facts(), []);
});

test("set_reminder fires the notifier", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const fired = [];
	const tools = createTools({ notify: (m) => fired.push(m) });
	const r = await tools.run("set_reminder", { minutes: 5, message: "Stretch" });
	assert.match(r.output, /Reminder set/);
	t.mock.timers.tick(5 * 60000);
	assert.deepEqual(fired, ["Stretch"]);
	tools.dispose();
});

test("web_search parses DuckDuckGo results", async () => {
	const html = `
		<div class="result results_links"><div class="links_main result__body">
		<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnaira&amp;rut=x">Naira <b>rate</b> today</a>
		<a class="result__snippet" href="#">The naira traded at &amp; around 1,500.</a></div></div>`;
	const parsed = parseDuckDuckGo(html);
	assert.deepEqual(parsed[0], { title: "Naira rate today", url: "https://example.com/naira", snippet: "The naira traded at & around 1,500." });

	const tools = createTools({
		fetchImpl: async () => new Response(html, { headers: { "content-type": "text/html" } }),
	});
	const r = await tools.run("web_search", { query: "naira rate" });
	assert.match(r.output, /1\. Naira rate today\n {3}https:\/\/example\.com\/naira/);
});

test("htmlToText strips scripts, tags and entities", () => {
	const out = htmlToText("<html><head><title>x</title></head><body><script>bad()</script><h1>Hi</h1><p>A &amp; B</p></body></html>");
	assert.equal(out, "Hi\n A & B");
});

test("system_info reports CPU and memory", async () => {
	const r = await createTools().run("system_info", {});
	assert.match(r.output, /CPU: .*% busy/);
	assert.match(r.output, /Memory: /);
});

test("unknown tools fail softly", async () => {
	const r = await createTools().run("teleport", {});
	assert.equal(r.ok, false);
});
