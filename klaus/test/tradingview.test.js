const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ta = require("../src/main/ta");
const { runIndicatorCode, describeResult } = require("../src/main/sandbox");
const { createTrading } = require("../src/main/trading");
const { createTools, extractPine, parseWingetSearch } = require("../src/main/tools");

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

function candles(n = 300) {
	return Array.from({ length: n }, (_, i) => {
		const base = 100 + i * 0.05 + Math.sin(i / 7) * 3;
		return { time: 1764000000 + i * 3600, open: base, high: base + 1 + (i % 3) * 0.2, low: base - 1 - (i % 2) * 0.2, close: base + Math.cos(i / 5) * 0.5, volume: 100 + (i % 10) };
	});
}
const cols = (cs) => ({ time: cs.map((c) => c.time), open: cs.map((c) => c.open), high: cs.map((c) => c.high), low: cs.map((c) => c.low), close: cs.map((c) => c.close), volume: cs.map((c) => c.volume) });

test("ta library matches Pine definitions on hand-checked values", () => {
	assert.deepEqual(ta.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
	const e = ta.ema([1, 2, 3, 4, 5], 3);
	assert.deepEqual(e.slice(0, 2), [null, null]);
	assert.ok(near(e[2], 2) && near(e[3], 3) && near(e[4], 4));
	const r = ta.rma([2, 4, 6, 8], 2);
	assert.deepEqual(r, [null, 3, 4.5, 6.25]);
	assert.deepEqual(ta.highest([1, 5, 3, 2], 2), [null, 5, 5, 3]);
	assert.deepEqual(ta.lowest([1, 5, 3, 2], 2), [null, 1, 3, 2]);
	assert.ok(near(ta.stdev([2, 4, 4, 4, 5, 5, 7, 9], 8)[7], 2));
	assert.deepEqual(ta.crossover([1, 2, 3], [2, 2, 2]), [false, false, true]);
	assert.deepEqual(ta.crossunder([3, 2, 1], [2, 2, 2]), [false, false, true]);
	assert.deepEqual(ta.change([1, 4, 9]), [null, 3, 5]);
});

test("composite indicators stay in range and line up", () => {
	const c = cols(candles());
	const r = ta.rsi(c.close, 14);
	assert.equal(r.length, c.close.length);
	assert.ok(r.filter((v) => v !== null).every((v) => v >= 0 && v <= 100));
	const m = ta.macd(c.close);
	assert.ok(near(m.hist.at(-1), m.macd.at(-1) - m.signal.at(-1)));
	const b = ta.bb(c.close, 20, 2);
	assert.ok(b.upper.at(-1) > b.basis.at(-1) && b.basis.at(-1) > b.lower.at(-1));
	const s = ta.stoch(c);
	assert.ok(s.k.at(-1) >= 0 && s.k.at(-1) <= 100);
	const v = ta.vwap(c);
	assert.ok(v.at(-1) > Math.min(...c.low) && v.at(-1) < Math.max(...c.high));
	const st = ta.supertrend(c, 3, 10);
	const last = st.supertrend.length - 1;
	assert.ok([1, -1].includes(st.direction[last]));
	assert.equal(st.direction[last] === -1, st.supertrend[last] < c.close[last], "uptrend line sits below price");
});

test("supertrend flips with the trend", () => {
	const up = Array.from({ length: 60 }, (_, i) => ({ time: i * 3600, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1 }));
	const down = Array.from({ length: 60 }, (_, i) => ({ time: (60 + i) * 3600, open: 160 - i * 2, high: 161 - i * 2, low: 159 - i * 2, close: 159.5 - i * 2, volume: 1 }));
	const st = ta.supertrend(cols([...up, ...down]), 3, 10);
	assert.equal(st.direction[55], -1);
	assert.equal(st.direction.at(-1), 1);
});

test("translated Pine code runs in the sandbox and signals are summarised", () => {
	const cs = candles();
	const code = `
const fast = ta.ema(c.close, 9);
const slow = ta.ema(c.close, 21);
return { fast, slow, buy: ta.crossover(fast, slow), sell: ta.crossunder(fast, slow) };`;
	const result = runIndicatorCode(code, cs);
	assert.equal(result.fast.length, cs.length);
	const text = describeResult(result, cs, { digits: 3 });
	assert.match(text, /fast: latest \d+\.\d+ \(last 5 bars/);
	assert.match(text, /buy: fired \d+ times, last at \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(\d+ bars ago\)/);
});

test("the sandbox blocks system access, string code and endless loops", () => {
	const cs = candles(50);
	assert.equal(runIndicatorCode("return typeof require + typeof process + typeof globalThis.fetch", cs), "undefinedundefinedundefined");
	assert.throws(() => runIndicatorCode('return this.constructor.constructor("return process")()', cs));
	assert.throws(() => runIndicatorCode('return ta.sma.constructor("return process")()', cs), /Code generation/);
	assert.throws(() => runIndicatorCode("while (true) {}", cs, { timeoutMs: 200 }), /timed out/);
	assert.throws(() => runIndicatorCode("return c.close.map(x =>", cs), SyntaxError);
});

function tradingWith(cs, approve = true) {
	const asked = [];
	const mt5 = { call: async (cmd, args) => (cmd === "candles" ? { symbol: "XAUUSD", digits: 2, candles: cs.slice(-(args.count || 500)) } : {}) };
	const t = createTrading({ mt5, confirmCode: async (r) => (asked.push(r), approve) });
	return { run: (n, a) => t.handlers[n](a), asked };
}

test("indicator tool computes built-ins with custom params", async () => {
	const { run } = tradingWith(candles());
	const out = await run("indicator", { symbol: "gold", timeframe: "H1", name: "rsi", params: { length: 21 } });
	assert.match(out, /^RSI \(length 21\) on XAUUSD H1/);
	assert.match(out, /rsi: latest \d+\.\d+/);
	const st = await run("indicator", { symbol: "gold", timeframe: "H4", name: "supertrend" });
	assert.match(st, /direction: latest -?1/);
	await assert.rejects(run("indicator", { symbol: "gold", name: "magic" }), /Unknown indicator/);
});

test("run_indicator needs approval and reports code errors back to the AI", async () => {
	const denied = tradingWith(candles(), false);
	assert.match(await denied.run("run_indicator", { symbol: "gold", timeframe: "H1", code: "return {}" }), /did not approve/);
	assert.match(denied.asked[0].detail, /cannot touch your files/);
	const ok = tradingWith(candles());
	const out = await ok.run("run_indicator", { symbol: "gold", timeframe: "H1", code: "return { hl: ta.zip(c.high, c.low, (h, l) => h - l) }" });
	assert.match(out, /Custom indicator on XAUUSD H1 \(300 candles/);
	assert.match(await ok.run("run_indicator", { symbol: "gold", timeframe: "H1", code: "return undefinedThing" }), /failed: undefinedThing is not defined/);
});

test("Pine source is found in TradingView page JSON or page text", () => {
	const json = '<script>{"x":1,"source":"//@version=5\\nindicator(\\"EMA Cross\\", overlay=true)\\nplot(ta.ema(close, 9))"}</script>';
	assert.equal(extractPine(json), '//@version=5\nindicator("EMA Cross", overlay=true)\nplot(ta.ema(close, 9))');
	const escaped = '{"code":"\\/\\/@version=6\\nindicator(\\"A\\")"}';
	assert.equal(extractPine(escaped), '//@version=6\nindicator("A")');
	const page = "<pre>//@version=5\nindicator(&quot;B&quot;)\nplot(close)</pre>";
	assert.match(extractPine(page), /^\/\/@version=5\nindicator\("B"\)/);
	assert.equal(extractPine("<html>protected script</html>"), null);
});

test("save_pine_script writes the file and copies it for pasting", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "klaus-pine-"));
	const realHome = os.homedir;
	os.homedir = () => home;
	try {
		let clip = "";
		const tools = createTools({ clipboard: { readText: () => clip, writeText: (t) => (clip = t) } });
		const code = '//@version=6\nindicator("London range")\nplot(close)';
		const r = await tools.run("save_pine_script", { name: "London range", code });
		assert.ok(r.ok, r.output);
		assert.equal(fs.readFileSync(path.join(home, "Documents", "Klaus", "Pine", "London range.pine"), "utf8"), code);
		assert.equal(clip, code);
		assert.equal((await tools.run("save_pine_script", { name: "x", code: "plot(close)" })).ok, false);
	} finally {
		os.homedir = realHome;
	}
});

test("open_tradingview asks, then opens the right chart", async () => {
	const opened = [];
	const tools = createTools({ confirm: async () => true, opener: { openExternal: async (u) => opened.push(u) }, sleep: async () => {} });
	const r = await tools.run("open_tradingview", { symbol: "oanda:xauusd", interval: "H4" });
	assert.ok(r.ok, r.output);
	assert.deepEqual(opened, ["https://www.tradingview.com/chart/?symbol=OANDA%3AXAUUSD&interval=240"]);
});

test("winget search output is parsed into app ids", () => {
	const out = "Name               Id                         Version   Source\r\n---------------------------------------------------------------\r\nTradingView        TradingView.TradingViewDesktop 2.9.3  winget\r\nTradingView Beta   TradingView.Beta           3.0.0     winget\r\n";
	const r = parseWingetSearch(out);
	assert.deepEqual(r.map((x) => [x.name, x.id, x.version, x.truncated]), [
		["TradingView", "TradingView.TradingViewDesktop", "2.9.3", false],
		["TradingView Beta", "TradingView.Beta", "3.0.0", false],
	]);
	assert.deepEqual(parseWingetSearch("No package found matching input criteria."), []);
});
