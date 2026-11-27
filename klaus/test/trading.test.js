const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { rsi, ema, atr, positionSize, roundDownToStep, summarise, session } = require("../src/main/analysis");
const { createTrading } = require("../src/main/trading");
const { createMt5 } = require("../src/main/mt5");

const GOLD = {
	symbol: "XAUUSD", digits: 2, point: 0.01, bid: 2650.1, ask: 2650.3, spread: 20, tick_size: 0.01, tick_value: 1,
	volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level: 0,
};
const ACCOUNT = { login: 1, server: "Demo", mode: "demo", currency: "USD", balance: 1000, equity: 1000, free_margin: 1000, profit: 0, leverage: 500, trade_allowed: true };

function fakeMt5(overrides = {}) {
	const calls = [];
	const data = {
		account: { ...ACCOUNT, ...overrides.account },
		symbol: { ...GOLD, ...overrides.symbol },
		positions: overrides.positions || [{ ticket: 111, symbol: "XAUUSD", side: "buy", volume: 0.05, open_price: 2640, sl: 2630, tp: 2670, price: 2651.2, profit: 56 }],
		orders: overrides.orders || [],
		place: { order: 9001, price: 2650.3, volume: 0.02 },
		modify: {},
		close: { price: 2651.1 },
		cancel: {},
	};
	return {
		calls,
		call: async (cmd, args) => {
			calls.push({ cmd, args });
			return data[cmd];
		},
	};
}

function setup({ approve = true, config = {}, mt5 = fakeMt5() } = {}) {
	const asked = [];
	const t = createTrading({
		mt5,
		getConfig: () => config,
		confirmTrade: async (req) => {
			asked.push(req);
			return approve;
		},
	});
	const run = (name, args = {}) => t.handlers[name](args);
	return { run, asked, mt5 };
}

test("indicators match known values", () => {
	assert.equal(rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), 100);
	assert.equal(rsi(Array(20).fill(5)), 50);
	const up = rsi([10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11]);
	assert.ok(up > 45 && up < 60, String(up));
	assert.deepEqual(ema([1, 2, 3, 4, 5], 3).map((v) => (v == null ? v : Number(v.toFixed(4)))), [null, null, 2, 3, 4]);
	const flat = Array.from({ length: 30 }, (_, i) => ({ time: i, open: 10, high: 11, low: 9, close: 10 }));
	assert.equal(atr(flat), 2);
});

test("position size for gold: $5 stop, 1% of $1000 is 0.02 lots", () => {
	const r = positionSize({ balance: 1000, riskPct: 1, entry: 2650, stopLoss: 2645, tickSize: 0.01, tickValue: 1, volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 });
	assert.equal(r.lots, 0.02);
	assert.equal(r.lossPerLot, 500);
	assert.equal(r.riskMoney, 10);
});

test("position size for EURUSD: 20 pip stop, 1% of $5000 is 0.25 lots", () => {
	const r = positionSize({ balance: 5000, riskPct: 1, entry: 1.085, stopLoss: 1.083, tickSize: 0.00001, tickValue: 1, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01 });
	assert.equal(r.lots, 0.25);
	assert.ok(Math.abs(r.riskMoney - 50) < 1e-6);
});

test("position size never rounds up past the risk, and flags trades below the minimum lot", () => {
	assert.equal(roundDownToStep(0.02999, 0.01), 0.02);
	assert.equal(roundDownToStep(0.3, 0.1), 0.3);
	const tiny = positionSize({ balance: 50, riskPct: 1, entry: 2650, stopLoss: 2640, tickSize: 0.01, tickValue: 1, volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01 });
	assert.equal(tiny.belowMinimum, true);
	assert.equal(tiny.minimumRisk, 10);
	assert.throws(() => positionSize({ balance: 1000, riskPct: 1, entry: 2650, stopLoss: 2650, tickSize: 0.01, tickValue: 1, volumeMin: 0.01, volumeStep: 0.01 }));
});

test("sessions by UTC time", () => {
	assert.equal(session(new Date(Date.UTC(2026, 10, 25, 8))), "London session");
	assert.equal(session(new Date(Date.UTC(2026, 10, 25, 13))), "London and New York overlap");
	assert.equal(session(new Date(Date.UTC(2026, 10, 25, 2))), "Asian session");
	assert.equal(session(new Date(Date.UTC(2026, 10, 28, 12))), "weekend, market closed");
});

test("analysis summary lists trend, RSI, levels and the previous day", () => {
	const candles = Array.from({ length: 250 }, (_, i) => {
		const base = 2600 + i * 0.4 + Math.sin(i / 5) * 6;
		return { time: i, open: base, high: base + 3, low: base - 3, close: base + 1 };
	});
	const text = summarise({ symbol: "XAUUSD", digits: 2, price: candles.at(-1).close, spread: 20, frames: { H1: candles }, daily: candles.slice(-5) });
	assert.match(text, /H1: (strong uptrend|leaning up)/);
	assert.match(text, /RSI \d+\.\d/);
	assert.match(text, /Support below: \d/);
	assert.match(text, /Previous day high/);
});

test("place_trade sizes from risk, shows everything and only sends after approval", async () => {
	const { run, asked, mt5 } = setup();
	const out = await run("place_trade", { symbol: "gold", side: "buy", stop_loss: 2645.3, take_profit: 2665.3, reason: "Bounce off London low" });
	assert.equal(asked.length, 1);
	assert.equal(asked[0].kind, "trade");
	assert.equal(asked[0].allowTask, false);
	assert.match(asked[0].title, /Buy XAUUSD on your demo account\?/);
	assert.match(asked[0].detail, /BUY 0\.02 lots XAUUSD at market \(about 2650\.30\)/);
	assert.match(asked[0].detail, /risk 10\.00 USD \(1\.00% of balance\)/);
	assert.match(asked[0].detail, /reward 30\.00 USD \(1:3\.0\)/);
	assert.match(asked[0].detail, /Why: Bounce off London low/);
	const place = mt5.calls.find((c) => c.cmd === "place");
	assert.deepEqual(place.args, { symbol: "XAUUSD", side: "buy", order_type: "market", price: 2650.3, volume: 0.02, sl: 2645.3, tp: 2665.3, comment: "Klaus" });
	assert.match(out, /Trade placed/);
});

test("nothing is sent when the trade is not approved", async () => {
	const { run, mt5 } = setup({ approve: false });
	const out = await run("place_trade", { symbol: "XAUUSD", side: "sell", stop_loss: 2655, reason: "x" });
	assert.match(out, /did not approve/);
	assert.equal(mt5.calls.some((c) => c.cmd === "place"), false);
});

test("trades without a valid stop loss, or above the limits, are refused before asking", async () => {
	const { run, asked } = setup({ config: { tradeMaxRiskPct: 2, tradeMaxLot: 0.5 } });
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", reason: "x" }), /needs a stop loss/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", stop_loss: 2660, reason: "x" }), /must be below/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "sell", stop_loss: 2640, reason: "x" }), /must be above/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", stop_loss: 2640, take_profit: 2600, reason: "x" }), /take profit must be above/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", stop_loss: 2640, volume: 0.05, reason: "x" }), /above your limit of 2%/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", stop_loss: 2650.29, volume: 0.6, reason: "x" }), /above your limit of 0\.5 lots/);
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", order_type: "limit", price: 2660, stop_loss: 2650, reason: "x" }), /buy limit must be below/);
	assert.equal(asked.length, 0);
});

test("trading refuses when Algo Trading is off", async () => {
	const { run } = setup({ mt5: fakeMt5({ account: { trade_allowed: false } }) });
	await assert.rejects(run("place_trade", { symbol: "XAUUSD", side: "buy", stop_loss: 2645, reason: "x" }), /Algo Trading/);
});

test("pending orders send the entry price", async () => {
	const { run, mt5 } = setup();
	const out = await run("place_trade", { symbol: "XAUUSD", side: "buy", order_type: "limit", price: 2640, stop_loss: 2635, take_profit: 2660, reason: "x" });
	assert.match(out, /Pending buy limit placed at 2640\.00/);
	const place = mt5.calls.find((c) => c.cmd === "place");
	assert.equal(place.args.price, 2640);
	assert.equal(place.args.volume, 0.02);
});

test("modify, close and cancel all need approval", async () => {
	const { run, asked, mt5 } = setup({ mt5: fakeMt5({ orders: [{ ticket: 222, symbol: "XAUUSD", type: "buy limit", volume: 0.02, price: 2620, sl: 2610, tp: 2660 }] }) });
	await run("modify_trade", { ticket: 111, stop_loss: 2640 });
	assert.match(asked[0].detail, /Stop loss: 2630 to 2640/);
	await assert.rejects(run("modify_trade", { ticket: 111, stop_loss: 2655 }), /must be below/);
	await run("close_trade", { ticket: 111, volume: 0.02 });
	assert.match(asked[1].detail, /Close 0\.02 of 0\.05 lots of BUY XAUUSD/);
	await run("cancel_order", { ticket: 222 });
	assert.equal(asked.length, 3);
	assert.deepEqual(
		mt5.calls.filter((c) => ["modify", "close", "cancel"].includes(c.cmd)).map((c) => c.cmd),
		["modify", "close", "cancel"],
	);
});

test("account summary warns about real money", async () => {
	const { run } = setup({ mt5: fakeMt5({ account: { mode: "real", profit: 56 } }) });
	const out = await run("trading_account");
	assert.match(out, /REAL MONEY/);
	assert.match(out, /#111 BUY 0\.05 XAUUSD from 2640, now 2651\.2, SL 2630, TP 2670, P\/L \+56\.00/);
});

function realBridge(logFile) {
	return createMt5({
		spawnImpl: (cmd, args, opts) =>
			spawn("python3", args, { ...opts, env: { ...process.env, PYTHONPATH: path.join(__dirname, "fixtures"), FAKE_MT5_LOG: logFile } }),
	});
}

test("the Python bridge builds correct MT5 requests (against a fake MetaTrader5 package)", async () => {
	const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "klaus-mt5-")), "requests.jsonl");
	const mt5 = realBridge(log);
	try {
		const account = await mt5.call("account");
		assert.equal(account.mode, "demo");
		assert.equal(account.trade_allowed, true);

		const sym = await mt5.call("symbol", { symbol: "XAUUSD" });
		assert.equal(sym.symbol, "XAUUSDm", "finds the broker's own name for gold");
		assert.equal(sym.tick_value, 1);

		const candles = await mt5.call("candles", { symbol: "XAUUSD", timeframe: "H1", count: 50 });
		assert.equal(candles.candles.length, 50);
		await assert.rejects(mt5.call("candles", { symbol: "XAUUSD", timeframe: "H2" }), /Unknown timeframe/);

		const positions = await mt5.call("positions");
		assert.deepEqual([positions[0].ticket, positions[0].side], [111, "buy"]);

		await mt5.call("place", { symbol: "XAUUSDm", side: "buy", order_type: "market", volume: 0.02, sl: 2645.304, tp: 2665.3 });
		await mt5.call("place", { symbol: "XAUUSDm", side: "sell", order_type: "stop", price: 2640, volume: 0.01, sl: 2645, tp: 2630 });
		await mt5.call("modify", { ticket: 111, sl: 2641 });
		await mt5.call("close", { ticket: 111, volume: 0.02 });
		await mt5.call("cancel", { ticket: 222 });
		await assert.rejects(mt5.call("close", { ticket: 999 }), /No open position/);

		const history = await mt5.call("history", { days: 7 });
		assert.equal(history.length, 2);
		assert.equal(history[0].profit, 39.5);

		const sent = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.deepEqual(
			{ action: sent[0].action, type: sent[0].type, price: sent[0].price, sl: sent[0].sl, tp: sent[0].tp, filling: sent[0].type_filling, magic: sent[0].magic },
			{ action: 1, type: 0, price: 2650.3, sl: 2645.3, tp: 2665.3, filling: 0, magic: 260427 },
		);
		assert.deepEqual({ action: sent[1].action, type: sent[1].type, price: sent[1].price, filling: sent[1].type_filling }, { action: 5, type: 5, price: 2640, filling: 2 });
		assert.deepEqual({ action: sent[2].action, position: sent[2].position, sl: sent[2].sl, tp: sent[2].tp }, { action: 6, position: 111, sl: 2641, tp: 2670 });
		assert.deepEqual(
			{ action: sent[3].action, position: sent[3].position, type: sent[3].type, volume: sent[3].volume, price: sent[3].price },
			{ action: 1, position: 111, type: 1, volume: 0.02, price: 2650.1 },
		);
		assert.deepEqual({ action: sent[4].action, order: sent[4].order }, { action: 8, order: 222 });
	} finally {
		mt5.stop();
	}
});

test("full path: Klaus trading tools through the real bridge", async () => {
	const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "klaus-mt5-")), "requests.jsonl");
	const mt5 = realBridge(log);
	const { run, asked } = setup({ mt5 });
	try {
		const analysis = await run("market_analysis", { symbol: "gold" });
		assert.match(analysis, /^XAUUSDm at 2650\.20 \(spread 20 points\)/);
		assert.match(analysis, /D1: .*\nH4: .*\nH1: .*\nM15: /);
		const out = await run("place_trade", { symbol: "gold", side: "buy", stop_loss: 2645.3, take_profit: 2665.3, reason: "test" });
		assert.match(out, /Trade placed: buy 0\.02 XAUUSDm filled at 2650\.30/);
		assert.equal(asked.length, 1);
		const sent = JSON.parse(fs.readFileSync(log, "utf8").trim());
		assert.equal(sent.volume, 0.02);
		assert.equal(sent.symbol, "XAUUSDm");
	} finally {
		mt5.stop();
	}
});

test("a missing Python gives clear install steps", async () => {
	const mt5 = createMt5({ getConfig: () => ({ pythonPath: "definitely-not-python-xyz" }) });
	await assert.rejects(mt5.call("account"), /Install Python 3 from python\.org/);
});
