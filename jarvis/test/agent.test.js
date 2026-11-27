const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAgent, createThinkFilter, stripThink, toolCallFromText, friendlyError } = require("../src/main/agent");
const { createTools } = require("../src/main/tools");
const { createMemory } = require("../src/main/memory");

function fakeOllama(script) {
	const requests = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => {
			body += c;
		});
		req.on("end", () => {
			const parsed = body ? JSON.parse(body) : null;
			requests.push(parsed);
			const step = script[requests.length - 1];
			if (!step) {
				res.writeHead(500);
				res.end("no more steps");
				return;
			}
			if (step.status) {
				res.writeHead(step.status, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: step.error }));
				return;
			}
			res.writeHead(200, { "Content-Type": "application/x-ndjson" });
			for (const chunk of step.chunks) res.write(`${JSON.stringify(chunk)}\n`);
			res.end();
		});
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() });
		});
	});
}

const text = (content, done = false) => ({ message: { role: "assistant", content }, done });

function setup(url, extra = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-"));
	const memory = createMemory(dir);
	const config = { ollamaUrl: url, model: "test-model", userName: "Divine", profile: "Engineer", autoApprove: false, ...extra };
	const tools = createTools({ getConfig: () => config, memory, confirm: async () => true });
	const agent = createAgent({ getConfig: () => config, tools, memory });
	return { agent, memory, tools, dir };
}

test("runs a tool call, feeds the result back and returns the final answer", async () => {
	const ollama = await fakeOllama([
		{
			chunks: [
				{ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "calculate", arguments: { expression: "12*12" } } }] }, done: false },
				text("", true),
			],
		},
		{ chunks: [text("That comes to "), text("144, sir."), text("", true)] },
	]);
	const { agent, memory } = setup(ollama.url);
	const events = [];
	const answer = await agent.ask("what is 12 times 12", { onEvent: (e) => events.push(e) });
	ollama.close();

	assert.equal(answer, "That comes to 144, sir.");
	assert.equal(ollama.requests.length, 2);
	const toolMsg = ollama.requests[1].messages.find((m) => m.role === "tool");
	assert.equal(toolMsg.content, "12*12 = 144");
	assert.equal(toolMsg.tool_name, "calculate");
	assert.ok(ollama.requests[0].tools.some((t) => t.function.name === "run_command"));
	assert.match(ollama.requests[0].messages[0].content, /Divine/);
	assert.deepEqual(
		events.filter((e) => e.type === "tool" || e.type === "tool_result").map((e) => e.type),
		["tool", "tool_result"],
	);
	assert.equal(events.at(-1).type, "done");
	assert.deepEqual(memory.history().map((m) => m.role), ["user", "assistant"]);
});

test("hides <think> blocks from the streamed text and the answer", async () => {
	const ollama = await fakeOllama([
		{ chunks: [text("<thi"), text("nk>secret plan</th"), text("ink>Hello "), text("there."), text("", true)] },
	]);
	const { agent } = setup(ollama.url);
	let streamed = "";
	const answer = await agent.ask("hi", {
		onEvent: (e) => {
			if (e.type === "token") streamed += e.text;
		},
	});
	ollama.close();
	assert.equal(answer, "Hello there.");
	assert.ok(!streamed.includes("secret"));
});

test("treats a JSON tool call written as plain text as a real tool call", async () => {
	const ollama = await fakeOllama([
		{ chunks: [text('{"name": "remember", "arguments": {"fact": "Divine likes jollof rice"}}'), text("", true)] },
		{ chunks: [text("Noted."), text("", true)] },
	]);
	const { agent, memory } = setup(ollama.url);
	const answer = await agent.ask("remember I like jollof rice");
	ollama.close();
	assert.equal(answer, "Noted.");
	assert.deepEqual(memory.facts(), ["Divine likes jollof rice"]);
});

test("asks for approval before running a command and respects a denial", async () => {
	const ollama = await fakeOllama([
		{
			chunks: [
				{ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "run_command", arguments: '{"command":"echo hi"}' } }] }, done: true },
			],
		},
		{ chunks: [text("Understood, I won't."), text("", true)] },
	]);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-"));
	const config = { ollamaUrl: ollama.url, model: "m", userName: "D", autoApprove: false };
	let asked = null;
	const tools = createTools({
		getConfig: () => config,
		confirm: async (req) => {
			asked = req;
			return false;
		},
	});
	const agent = createAgent({ getConfig: () => config, tools, memory: createMemory(dir) });
	await agent.ask("say hi in the terminal");
	ollama.close();
	assert.equal(asked.detail, "echo hi");
	assert.match(ollama.requests[1].messages.find((m) => m.role === "tool").content, /declined/);
});

test("explains a missing model in plain words", async () => {
	const ollama = await fakeOllama([{ status: 404, error: 'model "test-model" not found, try pulling it first' }]);
	const { agent } = setup(ollama.url);
	const events = [];
	const answer = await agent.ask("hi", { onEvent: (e) => events.push(e) });
	ollama.close();
	assert.match(answer, /ollama pull test-model/);
	assert.equal(events.at(-1).type, "error");
});

test("explains when Ollama is not running", async () => {
	const { agent } = setup("http://127.0.0.1:9");
	const answer = await agent.ask("hi");
	assert.match(answer, /can't reach Ollama/);
});

test("refuses a second request while busy", async () => {
	const ollama = await fakeOllama([{ chunks: [text("ok"), text("", true)] }]);
	const { agent } = setup(ollama.url);
	const first = agent.ask("one");
	await assert.rejects(agent.ask("two"), /still working/);
	await first;
	ollama.close();
});

test("think filter handles tags split across chunks", () => {
	const f = createThinkFilter();
	const out = ["Hi <th", "ink>x</thi", "nk> you", " there"].map(f).join("") + f.flush();
	assert.equal(out, "Hi  you there");
	assert.equal(stripThink("<think>a</think>Done"), "Done");
	assert.equal(stripThink("<think>unfinished"), "");
});

test("toolCallFromText ignores unknown tools and prose", () => {
	assert.equal(toolCallFromText("Hello there", ["open"]), null);
	assert.equal(toolCallFromText('{"name":"nope","arguments":{}}', ["open"]), null);
	const call = toolCallFromText('```json\n{"name":"open","parameters":{"target":"Spotify"}}\n```', ["open"]);
	assert.deepEqual(call.function, { name: "open", arguments: { target: "Spotify" } });
});

test("friendlyError suggests tool-capable models", () => {
	const msg = friendlyError(new Error("registry.ollama.ai/library/gemma does not support tools"), { model: "gemma", ollamaUrl: "x" });
	assert.match(msg, /qwen3:8b/);
});
