const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createCodingTools, globToRegex } = require("../src/main/coding");
const { createSkills, createSkillTools, createSelf } = require("../src/main/self");
const { openAiChat, toOpenAiMessages } = require("../src/main/providers");
const { createAgent } = require("../src/main/agent");
const { createTools } = require("../src/main/tools");

function project() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-proj-"));
	fs.mkdirSync(path.join(dir, "src"));
	fs.mkdirSync(path.join(dir, "node_modules", "dep"), { recursive: true });
	fs.writeFileSync(path.join(dir, "src", "app.js"), 'function greet(name) {\n\treturn "Hello " + name;\n}\n\nmodule.exports = { greet };\n');
	fs.writeFileSync(path.join(dir, "src", "util.ts"), "export const greet = 1;\n");
	fs.writeFileSync(path.join(dir, "node_modules", "dep", "index.js"), "greet()");
	fs.writeFileSync(path.join(dir, "package.json"), '{"name":"demo"}');
	return dir;
}

const tools = (approve = async () => true, guardWrite) => {
	const t = createCodingTools({ approve, guardWrite });
	return (name, args) => t.handlers[name](args);
};

test("view_code shows numbered lines and ranges", async () => {
	const dir = project();
	const run = tools();
	const out = await run("view_code", { path: path.join(dir, "src/app.js"), start_line: 2, end_line: 3 });
	assert.match(out, /\(6 lines\)\n2  \treturn "Hello " \+ name;\n3  \}/);
	assert.match(out, /3 more lines \(ask for start_line 4\)/);
});

test("edit_file replaces exactly one match after approval", async () => {
	const dir = project();
	const file = path.join(dir, "src/app.js");
	const asked = [];
	const run = tools(async (title, detail) => (asked.push({ title, detail }), true));
	const out = await run("edit_file", { path: file, old_text: 'return "Hello " + name;', new_text: "return `Hello ${name}!`;" });
	assert.match(out, /Edited/);
	assert.match(fs.readFileSync(file, "utf8"), /return `Hello \$\{name\}!`;/);
	assert.equal(asked[0].title, "Edit app.js?");
	assert.match(asked[0].detail, /- return "Hello " \+ name;\n\+ return `Hello \$\{name\}!`;/);
});

test("edit_file refuses missing, ambiguous and whitespace-only matches clearly", async () => {
	const dir = project();
	const file = path.join(dir, "src/app.js");
	fs.appendFileSync(file, "// greet\n// greet\n");
	const run = tools();
	await assert.rejects(run("edit_file", { path: file, old_text: "nope", new_text: "x" }), /not found.*Use view_code/);
	await assert.rejects(run("edit_file", { path: file, old_text: "// greet", new_text: "x" }), /appears 2 times/);
	await assert.rejects(run("edit_file", { path: file, old_text: 'return  "Hello "  + name;', new_text: "x" }), /differs only in spaces/);
	assert.match(await run("edit_file", { path: file, old_text: "// greet", new_text: "// hi", replace_all: true }), /2 places/);
	const denied = tools(async () => false);
	assert.match(await denied("edit_file", { path: file, old_text: "// hi\n// hi", new_text: "" }), /declined/);
	assert.match(fs.readFileSync(file, "utf8"), /\/\/ hi\n\/\/ hi/);
});

test("edit_file keeps $ signs in new text literally", async () => {
	const dir = project();
	const file = path.join(dir, "src/app.js");
	await tools()("edit_file", { path: file, old_text: "module.exports", new_text: "const price = '$&$1';\nmodule.exports" });
	assert.match(fs.readFileSync(file, "utf8"), /const price = '\$&\$1';/);
});

test("search_code finds matches, filters by file type and skips node_modules", async () => {
	const dir = project();
	const run = tools();
	const all = await run("search_code", { pattern: "greet", folder: dir });
	assert.match(all, /src[/\\]app\.js:1: function greet\(name\) \{/);
	assert.match(all, /src[/\\]util\.ts:1:/);
	assert.doesNotMatch(all, /node_modules/);
	const tsOnly = await run("search_code", { pattern: "greet", folder: dir, files: "*.ts" });
	assert.doesNotMatch(tsOnly, /app\.js/);
	const re = await run("search_code", { pattern: "return .* name", folder: dir, regex: true });
	assert.match(re, /app\.js:2:/);
	assert.match(await run("search_code", { pattern: "zzz", folder: dir }), /No matches/);
	assert.ok(globToRegex("*.ts,*.tsx").test("a/b/c.tsx"));
	assert.ok(!globToRegex("*.ts").test("a/b/c.js"));
});

test("project_tree lists folders first and hides node_modules", async () => {
	const dir = project();
	const out = await tools()("project_tree", { folder: dir });
	assert.match(out, /\n {2}src\/\n {4}app\.js\n {4}util\.ts\n {2}package\.json/);
	assert.doesNotMatch(out, /node_modules/);
});

test("background processes start, report output and stop", async () => {
	const dir = project();
	const t = createCodingTools({ approve: async () => true });
	const cmd = process.platform === "win32" ? "Write-Output started; Start-Sleep 30" : "echo started; sleep 30";
	const started = await t.handlers.start_process({ command: cmd, cwd: dir });
	assert.match(started, /Started process 1/);
	assert.match(started, /started/);
	assert.match(await t.handlers.check_process({ id: 1 }), /running for/);
	assert.match(await t.handlers.stop_process({ id: 1 }), /Stopped/);
	await assert.rejects(t.handlers.check_process({ id: 1 }), /No background process/);
	t.stopAll();
});

test("skills are saved, listed in the prompt, loaded and forgotten", async () => {
	const skills = createSkills(fs.mkdtempSync(path.join(os.tmpdir(), "klaus-skills-")));
	const t = createSkillTools(skills);
	assert.match(await t.handlers.save_skill({ name: "Morning gold brief", description: "When asked for the morning brief", steps: "1. market_analysis gold\n2. web_search gold news" }), /Learned a new skill/);
	assert.match(await t.handlers.save_skill({ name: "Morning gold brief", description: "Updated", steps: "1. x" }), /Updated/);
	assert.match(skills.prompt(), /- Morning gold brief: Updated/);
	assert.match(await t.handlers.use_skill({ name: "morning" }), /^# Morning gold brief\n> Updated\n\n1\. x/);
	assert.match(await t.handlers.forget_skill({ name: "Morning gold brief" }), /Forgot/);
	assert.equal(skills.prompt(), "");
	await assert.rejects(t.handlers.use_skill({ name: "nothing" }), /No skill/);
});

function selfSetup({ isPackaged = false, testsPass = true, approve = async () => true } = {}) {
	const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-app-"));
	fs.mkdirSync(path.join(appDir, "src", "main"), { recursive: true });
	fs.writeFileSync(path.join(appDir, "src", "main", "agent.js"), "original");
	fs.writeFileSync(path.join(appDir, "package.json"), "{}");
	const backupDir = path.join(appDir, "..", `${path.basename(appDir)}-backups`);
	let restarted = false;
	let tick = 0;
	const self = createSelf({
		appDir,
		backupDir,
		isPackaged,
		approve,
		runTests: async () => ({ code: testsPass ? 0 : 1, stdout: testsPass ? "# pass 5\n# fail 0" : "not ok 1 - thing\n# fail 1", stderr: "" }),
		restart: () => {
			restarted = true;
		},
		now: () => new Date(Date.UTC(2026, 10, 27, 12, 0, tick++)),
	});
	return { self, appDir, restarted: () => restarted };
}

test("Klaus must back up before editing its own code, and can roll back", async () => {
	const { self, appDir } = selfSetup();
	const own = path.join(appDir, "src", "main", "agent.js");
	assert.throws(() => self.guardWrite(own), /backup_self first/);
	assert.doesNotThrow(() => self.guardWrite(path.join(os.tmpdir(), "other.txt")));
	assert.match(await self.handlers.backup_self({ label: "faster replies" }), /Backed up my code as .*faster-replies/);
	assert.doesNotThrow(() => self.guardWrite(own));
	fs.writeFileSync(own, "broken change");
	assert.match(await self.handlers.test_self(), /All tests pass/);
	assert.match(await self.handlers.rollback_self({}), /Restored/);
	assert.equal(fs.readFileSync(own, "utf8"), "original");
	self.beginTask();
	assert.throws(() => self.guardWrite(own), /backup_self first/, "a new request needs a new backup");
	assert.match(await self.handlers.klaus_source(), /My source code is in .*\nsrc\/main\/: agent\.js/);
});

test("failing self tests are reported, and restart needs approval", async () => {
	const failing = selfSetup({ testsPass: false });
	assert.match(await failing.self.handlers.test_self(), /Tests FAILED.*\nnot ok 1 - thing/);
	const denied = selfSetup({ approve: async () => false });
	assert.match(await denied.self.handlers.restart_self(), /declined/);
	assert.equal(denied.restarted(), false);
});

test("an installed (packaged) Klaus cannot change its own code", async () => {
	const { self, appDir } = selfSetup({ isPackaged: true });
	assert.throws(() => self.guardWrite(path.join(appDir, "src", "main", "agent.js")), /installed app/);
	assert.match(await self.handlers.klaus_source(), /sealed/);
	await assert.rejects(self.handlers.backup_self({}), /Installed apps/);
});

test("write_file and edit_file are blocked on Klaus's own code until a backup", async () => {
	const { self, appDir } = selfSetup();
	const own = path.join(appDir, "src", "main", "agent.js");
	const t = createTools({ getConfig: () => ({ autoApprove: true }), guardWrite: (f) => self.guardWrite(f), extensions: [createCodingTools({ approve: async () => true, guardWrite: (f) => self.guardWrite(f) })] });
	assert.match((await t.run("write_file", { path: own, content: "x" })).output, /backup_self first/);
	assert.match((await t.run("edit_file", { path: own, old_text: "original", new_text: "x" })).output, /backup_self first/);
	await self.handlers.backup_self({});
	assert.ok((await t.run("edit_file", { path: own, old_text: "original", new_text: "improved" })).ok);
	assert.equal(fs.readFileSync(own, "utf8"), "improved");
});

test("OpenAI-style messages get matching tool call ids", () => {
	const out = toOpenAiMessages([
		{ role: "system", content: "s" },
		{ role: "user", content: "u" },
		{ role: "assistant", content: "", tool_calls: [{ function: { name: "a", arguments: { x: 1 } } }, { function: { name: "b", arguments: "{}" } }] },
		{ role: "tool", tool_name: "a", content: "ra" },
		{ role: "tool", tool_name: "b", content: "rb" },
	]);
	assert.deepEqual(out[2].tool_calls.map((c) => [c.id, c.function.name, c.function.arguments]), [["call_1", "a", '{"x":1}'], ["call_2", "b", "{}"]]);
	assert.deepEqual([out[3].tool_call_id, out[4].tool_call_id], ["call_1", "call_2"]);
});

function fakeOpenAi(script) {
	const bodies = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			bodies.push({ auth: req.headers.authorization, body: JSON.parse(body) });
			const step = script[bodies.length - 1];
			if (step.status) {
				res.writeHead(step.status, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: { message: step.error } }));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			for (const chunk of step) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
			res.end("data: [DONE]\n\n");
		});
	});
	return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ url: `http://127.0.0.1:${server.address().port}/v1`, bodies, close: () => server.close() })));
}

const delta = (d) => ({ choices: [{ delta: d }] });

test("the agent works with an OpenAI-compatible brain, including streamed tool calls", async () => {
	const api = await fakeOpenAi([
		[
			delta({ tool_calls: [{ index: 0, id: "abc", function: { name: "calcu", arguments: '{"expres' } }] }),
			delta({ tool_calls: [{ index: 0, function: { name: "late", arguments: 'sion":"6*7"}' } }] }),
		],
		[delta({ content: "That is " }), delta({ content: "42." })],
	]);
	const config = { provider: "openai", apiBaseUrl: api.url, apiModel: "test-model", apiKey: "sk-test", userName: "D" };
	const agent = createAgent({ getConfig: () => config, tools: createTools({ getConfig: () => config }) });
	const answer = await agent.ask("6 times 7?");
	api.close();
	assert.equal(answer, "That is 42.");
	assert.equal(api.bodies[0].auth, "Bearer sk-test");
	assert.equal(api.bodies[0].body.model, "test-model");
	const second = api.bodies[1].body.messages;
	assert.equal(second.at(-2).tool_calls[0].id, "abc");
	assert.deepEqual(second.at(-1), { role: "tool", tool_call_id: "abc", content: "6*7 = 42" });
});

test("API errors are explained plainly", async () => {
	const api = await fakeOpenAi([{ status: 401, error: "invalid key" }, { status: 429, error: "slow down" }]);
	const opts = (cfg) => ({ config: { apiBaseUrl: api.url, apiKey: "k", apiModel: "m", ...cfg }, messages: [], tools: [], onText: () => {}, fetchImpl: fetch });
	await assert.rejects(openAiChat(opts()), /API key was refused \(invalid key\)/);
	await assert.rejects(openAiChat(opts()), /rate limit was hit/);
	await assert.rejects(openAiChat(opts({ apiKey: "" })), /Add your API key/);
	api.close();
});
