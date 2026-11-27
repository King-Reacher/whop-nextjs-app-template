const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { parseNvidiaSmi, recommend, detectHardware, createBrainManager, createBrainTools } = require("../src/main/brain");
const { createGithubTools, parseRepo, parseGithubLink } = require("../src/main/github");

const hw = (ramGb, gpus = [], appleSilicon = false) => ({ ramGb, gpus, appleSilicon, cores: 8, cpu: "cpu", platform: "win32" });

test("nvidia-smi output is parsed", () => {
	assert.deepEqual(parseNvidiaSmi("NVIDIA GeForce RTX 4060 Laptop GPU, 8188\n"), [{ name: "NVIDIA GeForce RTX 4060 Laptop GPU", vramGb: 8 }]);
	assert.deepEqual(parseNvidiaSmi(""), []);
});

test("hardware detection reads RAM and the graphics card", async () => {
	const found = await detectHardware({ run: async () => ({ code: 0, stdout: "RTX 3090, 24576" }), platform: "linux", totalmem: 32 * 1024 ** 3, cpus: [{ model: "Ryzen" }], arch: "x64" });
	assert.equal(found.ramGb, 32);
	assert.deepEqual(found.gpus, [{ name: "RTX 3090", vramGb: 24 }]);
	const none = await detectHardware({ run: async () => ({ code: 1, stdout: "" }), platform: "win32", totalmem: 8 * 1024 ** 3, cpus: [{ model: "i5" }] });
	assert.deepEqual(none.gpus, []);
});

test("the recommended brain fits the laptop", () => {
	assert.equal(recommend(hw(8)).brain.name, "qwen3:4b");
	assert.equal(recommend(hw(16)).brain.name, "qwen3:8b");
	assert.equal(recommend(hw(32)).brain.name, "gpt-oss:20b", "processor only: prefer a fast mixture-of-experts model");
	assert.equal(recommend(hw(64)).brain.name, "qwen3-coder:30b");
	assert.equal(recommend(hw(16, [{ name: "RTX 4060", vramGb: 8 }])).brain.name, "qwen3:8b");
	assert.equal(recommend(hw(32, [{ name: "RTX 4070", vramGb: 12 }])).brain.name, "gpt-oss:20b");
	assert.equal(recommend(hw(32, [{ name: "RTX 4090", vramGb: 24 }])).brain.name, "qwen3:32b");
	assert.equal(recommend(hw(32, [], true)).brain.name, "qwen3-coder:30b");
	assert.equal(recommend(hw(128, [], true)).brain.name, "gpt-oss:120b");
	assert.equal(recommend(hw(8)).eyes.name, "qwen2.5vl:3b");
	assert.equal(recommend(hw(32, [{ name: "RTX 4090", vramGb: 24 }])).eyes.name, "qwen2.5vl:7b");
});

function fakeOllama(models = []) {
	const pulled = [];
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			if (req.url === "/api/tags") {
				res.end(JSON.stringify({ models: models.map((name) => ({ name, size: 5 * 1024 ** 3 })) }));
				return;
			}
			const { model } = JSON.parse(body);
			pulled.push(model);
			if (model === "nope:1b") {
				res.writeHead(200);
				res.end(`${JSON.stringify({ error: "pull model manifest: file does not exist" })}\n`);
				return;
			}
			res.writeHead(200, { "Content-Type": "application/x-ndjson" });
			for (const line of [{ status: "pulling manifest" }, { status: "pulling abc", total: 1000, completed: 0 }, { status: "pulling abc", total: 1000, completed: 500 }, { status: "pulling abc", total: 1000, completed: 1000 }, { status: "success" }]) {
				res.write(`${JSON.stringify(line)}\n`);
			}
			models.push(model);
			res.end();
		});
	});
	return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ url: `http://127.0.0.1:${server.address().port}`, pulled, close: () => server.close() })));
}

test("models download from Ollama with progress, and switch when asked", async (t0) => {
	const o = await fakeOllama(["qwen3:8b"]);
	t0.after(o.close);
	const cfg = { ollamaUrl: o.url, model: "qwen3:8b", visionModel: "qwen2.5vl:3b", provider: "ollama" };
	const progress = [];
	const manager = createBrainManager({ getConfig: () => cfg, run: async () => ({ code: 1, stdout: "" }), onProgress: (p) => progress.push(p) });
	const asked = [];
	const t = createBrainTools({ manager, getConfig: () => cfg, setConfig: (p) => Object.assign(cfg, p), approve: async (title, d) => (asked.push(d), true) });
	const out = await t.handlers.get_model({ name: "qwen3-coder:30b", use_as: "brain" });
	assert.match(out, /Downloaded qwen3-coder:30b and made it my brain/);
	assert.equal(cfg.model, "qwen3-coder:30b");
	assert.match(asked[0], /Codex-style coding agent, fast .*\nAbout 19 GB download/);
	assert.deepEqual(progress.filter((p) => p.pct !== undefined).map((p) => p.pct), [0, 50, 100, 100]);
	await assert.rejects(t.handlers.get_model({ name: "nope:1b" }), /file does not exist/);
	await assert.rejects(t.handlers.use_model({ name: "llama3.3:70b" }), /isn't downloaded/);
	assert.match(await t.handlers.use_model({ name: "qwen3:8b" }), /Switched my brain/);
	assert.match(await t.handlers.brain_status(), /Installed models: qwen3:8b \(5 GB\), qwen3-coder:30b \(5 GB\)/);
	o.close();
});

test("upgrade_brain installs Ollama when missing, then fetches the best models", async (t0) => {
	const o = await fakeOllama([]);
	t0.after(o.close);
	const cfg = { ollamaUrl: "http://127.0.0.1:9", model: "qwen3:8b", visionModel: "x", provider: "openai" };
	let installedOllama = false;
	const manager = createBrainManager({
		getConfig: () => cfg,
		run: async () => ({ code: 1, stdout: "" }),
		spawnImpl: () => {
			const { EventEmitter } = require("node:events");
			const child = new EventEmitter();
			child.unref = () => {};
			setImmediate(() => {
				if (installedOllama) {
					cfg.ollamaUrl = o.url;
					child.emit("spawn");
				} else child.emit("error", Object.assign(new Error("not found"), { code: "ENOENT" }));
			});
			return child;
		},
	});
	const t = createBrainTools({
		manager,
		getConfig: () => cfg,
		setConfig: (p) => Object.assign(cfg, p),
		approve: async () => true,
		installApp: async (name) => {
			installedOllama = true;
			return { installed: true, output: `Installed ${name}.` };
		},
	});
	const out = await t.handlers.upgrade_brain();
	assert.match(out, /^Installed Ollama\./);
	assert.match(out, /Downloaded qwen3:\db and made it my brain/);
	assert.match(out, /made it my eyes/);
	assert.equal(cfg.provider, "ollama");
	assert.equal(o.pulled[0], cfg.model);
	assert.match(o.pulled[1], /^qwen2\.5vl:\db$/);
	assert.equal(cfg.visionModel, o.pulled[1]);
	o.close();
});

test("GitHub repo names and links are understood", () => {
	assert.deepEqual(parseRepo("ollama/ollama"), { owner: "ollama", repo: "ollama", full: "ollama/ollama" });
	assert.equal(parseRepo("https://github.com/QwenLM/Qwen3-Coder.git").full, "QwenLM/Qwen3-Coder");
	assert.deepEqual(parseGithubLink("https://github.com/a/b/blob/main/src/x.py"), { repo: "a/b", ref: "main", path: "src/x.py" });
	assert.throws(() => parseRepo("not a repo"), /isn't a GitHub repo/);
});

function fakeGithub() {
	const seen = [];
	const fetchImpl = async (url, opts) => {
		seen.push({ url, accept: opts.headers.Accept });
		const json = (d) => new Response(JSON.stringify(d), { status: 200 });
		if (url.includes("/search/repositories")) return json({ items: [{ full_name: "a/mt5-bot", stargazers_count: 1234, language: "Python", pushed_at: "2026-10-01T00:00:00Z", description: "An MT5 bot" }] });
		if (url.endsWith("/repos/a/b")) return json({ full_name: "a/b", description: "Demo", stargazers_count: 5, forks_count: 1, language: "JS", license: { spdx_id: "MIT" }, default_branch: "main", pushed_at: "2026-11-01" });
		if (url.endsWith("/readme")) return new Response("# Demo\nHello");
		if (url.endsWith("/repos/a/b/contents")) return json([{ name: "src", type: "dir" }, { name: "README.md", type: "file", size: 12 }]);
		if (url.includes("/contents/src?") || url.endsWith("/contents/src")) return json([{ name: "x.py", type: "file", size: 20 }]);
		if (url.includes("/contents/src/x.py")) return opts.headers.Accept.includes("raw") ? new Response("print('hi')") : json({ size: 11, type: "file" });
		if (url.includes("/repos/a/missing")) return new Response("", { status: 404 });
		return new Response("", { status: 500 });
	};
	return { seen, fetchImpl };
}

test("GitHub tools search, show repos and read files", async () => {
	const g = fakeGithub();
	const t = createGithubTools({ fetchImpl: g.fetchImpl, approve: async () => true, run: async () => ({ code: 0 }) });
	assert.match(await t.handlers.github_search({ query: "mt5 bot", language: "Python" }), /1\. a\/mt5-bot \(1,234 stars, Python, updated 2026-10-01\)\n {3}An MT5 bot/);
	assert.match(g.seen[0].url, /q=mt5%20bot%20language%3APython/);
	const repo = await t.handlers.github_repo({ repo: "https://github.com/a/b" });
	assert.match(repo, /a\/b: Demo\n5 stars, 1 forks, JS, licence MIT/);
	assert.match(repo, /Top level: src\/, README\.md/);
	assert.match(repo, /README:\n# Demo\nHello/);
	assert.match(await t.handlers.github_read({ repo: "a/b", path: "src" }), /\[folder\]|x\.py \(20 bytes\)/);
	assert.match(await t.handlers.github_read({ repo: "https://github.com/a/b/blob/main/src/x.py" }), /a\/b\/src\/x\.py\nprint\('hi'\)/);
	assert.ok(g.seen.some((s) => s.url.includes("ref=main")));
	await assert.rejects(t.handlers.github_repo({ repo: "a/missing" }), /Not found on GitHub/);
});

test("clone_repo asks first and runs a shallow git clone", async () => {
	const os = require("node:os");
	const path = require("node:path");
	const fs = require("node:fs");
	const runs = [];
	const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "klaus-clone-")), "b");
	const t = createGithubTools({ approve: async () => true, run: async (cmd) => (runs.push(cmd), { code: 0, stdout: "", stderr: "" }), platform: "linux" });
	assert.match(await t.handlers.clone_repo({ repo: "a/b", folder: dest }), /Downloaded github\.com\/a\/b/);
	assert.equal(runs[0], `git clone --depth 1 'https://github.com/a/b.git' '${dest}'`);
	const denied = createGithubTools({ approve: async () => false, run: async () => assert.fail("must not run") });
	assert.match(await denied.handlers.clone_repo({ repo: "a/b", folder: `${dest}2` }), /declined/);
});

test("declining the Ollama install stops the setup honestly", async () => {
	const cfg = { ollamaUrl: "http://127.0.0.1:9", model: "qwen3:8b", visionModel: "x" };
	const { EventEmitter } = require("node:events");
	const manager = createBrainManager({
		getConfig: () => cfg,
		run: async () => ({ code: 1, stdout: "" }),
		spawnImpl: () => {
			const child = new EventEmitter();
			setImmediate(() => child.emit("error", Object.assign(new Error("nope"), { code: "ENOENT" })));
			return child;
		},
	});
	const t = createBrainTools({ manager, getConfig: () => cfg, setConfig: () => {}, approve: async () => true, installApp: async () => ({ installed: false, output: "The user declined installing Ollama." }) });
	const out = await t.handlers.upgrade_brain();
	assert.match(out, /declined installing Ollama\.\nI need Ollama to run my own brain/);
	assert.doesNotMatch(out, /was installed/);
});
