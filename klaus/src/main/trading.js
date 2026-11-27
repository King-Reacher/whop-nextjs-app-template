const { summarise, positionSize, roundDownToStep } = require("./analysis");
const ta = require("./ta");
const { runIndicatorCode, describeResult } = require("./sandbox");

const BUILT_IN = {
	rsi: { params: { length: 14 }, run: (c, p) => ({ rsi: ta.rsi(c.close, p.length) }) },
	macd: { params: { fast: 12, slow: 26, signal: 9 }, run: (c, p) => ta.macd(c.close, p.fast, p.slow, p.signal) },
	bb: { params: { length: 20, mult: 2 }, run: (c, p) => ta.bb(c.close, p.length, p.mult) },
	stoch: { params: { k: 14, smooth: 3, d: 3 }, run: (c, p) => ta.stoch(c, p.k, p.smooth, p.d) },
	atr: { params: { length: 14 }, run: (c, p) => ({ atr: ta.atr(c, p.length) }) },
	ema: { params: { length: 20 }, run: (c, p) => ({ ema: ta.ema(c.close, p.length) }) },
	sma: { params: { length: 20 }, run: (c, p) => ({ sma: ta.sma(c.close, p.length) }) },
	vwap: { params: {}, run: (c) => ({ vwap: ta.vwap(c) }) },
	supertrend: { params: { factor: 3, atrLength: 10 }, run: (c, p) => ta.supertrend(c, p.factor, p.atrLength) },
};

function toColumns(candles) {
	const c = {
		time: candles.map((b) => b.time), open: candles.map((b) => b.open), high: candles.map((b) => b.high),
		low: candles.map((b) => b.low), close: candles.map((b) => b.close), volume: candles.map((b) => b.volume || 0),
	};
	return c;
}

const ALIASES = {
	gold: "XAUUSD", xau: "XAUUSD", silver: "XAGUSD", xag: "XAGUSD", bitcoin: "BTCUSD", btc: "BTCUSD", ethereum: "ETHUSD",
	eth: "ETHUSD", dow: "US30", "dow jones": "US30", nasdaq: "NAS100", "s&p": "SPX500", "s&p 500": "SPX500", oil: "USOIL",
	"crude oil": "USOIL", euro: "EURUSD", cable: "GBPUSD", pound: "GBPUSD", yen: "USDJPY", dollar: "DXY",
};

const fixed = (n, d) => (n == null || !Number.isFinite(Number(n)) ? "n/a" : Number(n).toFixed(d));

const DEFINITIONS = [
	{
		name: "trading_account",
		description: "MetaTrader 5 account: balance, equity, margin, open positions with profit, and pending orders.",
		parameters: { type: "object", properties: {} },
	},
	{
		name: "market_price",
		description: "Live bid, ask and spread for a symbol, e.g. 'XAUUSD', 'gold', 'EURUSD'.",
		parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] },
	},
	{
		name: "market_analysis",
		description:
			"Exact technical picture of a symbol from MT5 data: trend on D1, H4, H1 and M15, EMA20/50/200, RSI, ATR, nearby support and resistance, previous day high and low, and the current session. Use it before suggesting any trade.",
		parameters: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] },
	},
	{
		name: "get_candles",
		description: "Recent candles (time, open, high, low, close) for a symbol and timeframe, to look closely at price action.",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				timeframe: { type: "string", enum: ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] },
				count: { type: "number", description: "How many, up to 100, default 30" },
			},
			required: ["symbol", "timeframe"],
		},
	},
	{
		name: "position_size",
		description: "Work out the lot size for a trade from the stop loss and the risk percent of the balance.",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				stop_loss: { type: "number" },
				entry: { type: "number", description: "Entry price, defaults to the current price" },
				risk_percent: { type: "number" },
			},
			required: ["symbol", "stop_loss"],
		},
	},
	{
		name: "place_trade",
		description:
			"Open a trade in MetaTrader 5. A stop loss is required. Leave volume empty to size it from risk_percent. The user sees every detail and must approve it before anything is sent.",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				side: { type: "string", enum: ["buy", "sell"] },
				stop_loss: { type: "number" },
				take_profit: { type: "number" },
				order_type: { type: "string", enum: ["market", "limit", "stop"], description: "Default market" },
				price: { type: "number", description: "Entry price, required for limit and stop orders" },
				volume: { type: "number", description: "Lot size, optional" },
				risk_percent: { type: "number", description: "Percent of balance to risk, optional" },
				reason: { type: "string", description: "One or two sentences on why, shown to the user" },
			},
			required: ["symbol", "side", "stop_loss", "reason"],
		},
	},
	{
		name: "modify_trade",
		description: "Change the stop loss or take profit of an open position or pending order (e.g. move stop loss to break even).",
		parameters: {
			type: "object",
			properties: { ticket: { type: "number" }, stop_loss: { type: "number" }, take_profit: { type: "number" } },
			required: ["ticket"],
		},
	},
	{
		name: "close_trade",
		description: "Close an open position, fully or partly.",
		parameters: {
			type: "object",
			properties: { ticket: { type: "number" }, volume: { type: "number", description: "Lots to close, default all" } },
			required: ["ticket"],
		},
	},
	{
		name: "cancel_order",
		description: "Cancel a pending order.",
		parameters: { type: "object", properties: { ticket: { type: "number" } }, required: ["ticket"] },
	},
	{
		name: "indicator",
		description:
			"Calculate a standard TradingView indicator on real MT5 prices: rsi, macd, bb (Bollinger Bands), stoch, atr, ema, sma, vwap, supertrend. Optional params override defaults, e.g. {\"length\": 21}.",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				timeframe: { type: "string", enum: ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] },
				name: { type: "string", enum: ["rsi", "macd", "bb", "stoch", "atr", "ema", "sma", "vwap", "supertrend"] },
				params: { type: "object" },
			},
			required: ["symbol", "timeframe", "name"],
		},
	},
	{
		name: "run_indicator",
		description:
			"Run a custom indicator, for example one translated from TradingView Pine Script, on real MT5 candles. Write the body of a JavaScript function. It gets c (arrays c.open, c.high, c.low, c.close, c.volume, c.time, c.hl2, c.hlc3, c.ohlc4) and ta (Pine-like: ta.sma, ta.ema, ta.rma, ta.wma, ta.rsi(src,len), ta.atr(c,len), ta.macd, ta.bb, ta.stoch(c,...), ta.vwap(c), ta.supertrend(c,factor,len), ta.highest, ta.lowest, ta.stdev, ta.change, ta.crossover(a,b), ta.crossunder(a,b), ta.zip(a,b,fn), ta.series(n,value)). Every series is an array as long as the candles, with null while warming up. Return an object of named series (numbers, or true/false for signals). Example: const f = ta.ema(c.close, 9), s = ta.ema(c.close, 21); return { fast: f, slow: s, buy: ta.crossover(f, s), sell: ta.crossunder(f, s) };",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				timeframe: { type: "string", enum: ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] },
				code: { type: "string" },
				bars: { type: "number", description: "How many candles of history, default 500" },
			},
			required: ["symbol", "timeframe", "code"],
		},
	},
	{
		name: "trade_history",
		description: "Closed trades and total profit or loss over recent days.",
		parameters: { type: "object", properties: { days: { type: "number", description: "Default 7" } } },
	},
];

function createTrading({ mt5, getConfig = () => ({}), confirmTrade, confirmCode = async () => false, now = () => new Date() }) {
	const cfg = () => ({ tradeRiskPct: 1, tradeMaxRiskPct: 2, tradeMaxLot: 1, ...getConfig() });
	const sym = (s) => ALIASES[String(s || "").trim().toLowerCase()] || String(s || "").trim();

	function accountLine(a) {
		const label = a.mode === "real" ? "REAL MONEY" : a.mode.toUpperCase();
		return `Account ${a.login} on ${a.server} (${label})`;
	}

	async function ask(title, lines) {
		return Boolean(await confirmTrade({ title, detail: lines.filter(Boolean).join("\n"), kind: "trade", allowTask: false }));
	}

	async function findPosition(ticket) {
		const [positions, orders] = await Promise.all([mt5.call("positions"), mt5.call("orders")]);
		return {
			position: positions.find((p) => p.ticket === Number(ticket)),
			order: orders.find((o) => o.ticket === Number(ticket)),
		};
	}

	const handlers = {
		async trading_account() {
			const [a, positions, orders] = await Promise.all([mt5.call("account"), mt5.call("positions"), mt5.call("orders")]);
			const lines = [
				`${accountLine(a)}, ${a.currency}. Balance ${fixed(a.balance, 2)}, equity ${fixed(a.equity, 2)}, floating ${a.profit >= 0 ? "+" : ""}${fixed(a.profit, 2)}, free margin ${fixed(a.free_margin, 2)}, leverage 1:${a.leverage}.`,
			];
			if (!a.trade_allowed) lines.push("Algo Trading is switched off in MT5, so I can read but not trade.");
			lines.push(positions.length ? "Open positions:" : "No open positions.");
			for (const p of positions) {
				lines.push(
					`#${p.ticket} ${p.side.toUpperCase()} ${p.volume} ${p.symbol} from ${p.open_price}, now ${p.price}, SL ${p.sl || "none"}, TP ${p.tp || "none"}, P/L ${p.profit >= 0 ? "+" : ""}${fixed(p.profit, 2)}`,
				);
			}
			if (orders.length) lines.push("Pending orders:");
			for (const o of orders) lines.push(`#${o.ticket} ${o.type} ${o.volume} ${o.symbol} at ${o.price}, SL ${o.sl || "none"}, TP ${o.tp || "none"}`);
			return lines.join("\n");
		},

		async market_price({ symbol }) {
			const s = await mt5.call("symbol", { symbol: sym(symbol) });
			return `${s.symbol}: bid ${fixed(s.bid, s.digits)}, ask ${fixed(s.ask, s.digits)}, spread ${s.spread} points.`;
		},

		async market_analysis({ symbol }) {
			const s = await mt5.call("symbol", { symbol: sym(symbol) });
			const get = (timeframe, count) =>
				mt5
					.call("candles", { symbol: s.symbol, timeframe, count })
					.then((r) => r.candles)
					.catch(() => null);
			const [d1, h4, h1, m15] = await Promise.all([get("D1", 120), get("H4", 250), get("H1", 250), get("M15", 200)]);
			return summarise({
				symbol: s.symbol,
				digits: s.digits,
				price: (s.bid + s.ask) / 2,
				spread: s.spread,
				frames: { D1: d1, H4: h4, H1: h1, M15: m15 },
				daily: d1,
				now: now(),
			});
		},

		async get_candles({ symbol, timeframe = "H1", count = 30 }) {
			const n = Math.max(5, Math.min(100, Number(count) || 30));
			const r = await mt5.call("candles", { symbol: sym(symbol), timeframe, count: n });
			const rows = r.candles.map((c) => {
				const t = new Date(c.time * 1000).toISOString().slice(0, 16).replace("T", " ");
				return `${t} O ${fixed(c.open, r.digits)} H ${fixed(c.high, r.digits)} L ${fixed(c.low, r.digits)} C ${fixed(c.close, r.digits)}`;
			});
			return `${r.symbol} ${timeframe}, oldest first (UTC):\n${rows.join("\n")}`;
		},

		async position_size({ symbol, stop_loss, entry, risk_percent }) {
			const [a, s] = await Promise.all([mt5.call("account"), mt5.call("symbol", { symbol: sym(symbol) })]);
			const price = Number(entry) || (Number(stop_loss) < s.bid ? s.ask : s.bid);
			const risk = Number(risk_percent) || cfg().tradeRiskPct;
			const r = positionSize({
				balance: a.balance,
				riskPct: risk,
				entry: price,
				stopLoss: Number(stop_loss),
				tickSize: s.tick_size,
				tickValue: s.tick_value,
				volumeMin: s.volume_min,
				volumeMax: s.volume_max,
				volumeStep: s.volume_step,
			});
			if (r.belowMinimum) {
				return `Risking ${risk}% (${fixed((a.balance * risk) / 100, 2)} ${a.currency}) is less than the smallest lot allows: ${s.volume_min} lots would risk ${fixed(r.minimumRisk, 2)} ${a.currency}. Use a tighter stop loss or accept more risk.`;
			}
			return `${r.lots} lots. Stop ${fixed(Math.abs(price - stop_loss), s.digits)} away from ${fixed(price, s.digits)} risks ${fixed(r.riskMoney, 2)} ${a.currency} (${fixed((r.riskMoney / a.balance) * 100, 2)}% of ${fixed(a.balance, 2)}).`;
		},

		async place_trade(args) {
			const c = cfg();
			const side = String(args.side || "").toLowerCase();
			const type = String(args.order_type || "market").toLowerCase();
			if (!["buy", "sell"].includes(side)) throw new Error("side must be buy or sell");
			if (!["market", "limit", "stop"].includes(type)) throw new Error("order_type must be market, limit or stop");
			const sl = Number(args.stop_loss);
			if (!(sl > 0)) throw new Error("Every trade needs a stop loss");
			const tp = args.take_profit ? Number(args.take_profit) : 0;

			const [a, s] = await Promise.all([mt5.call("account"), mt5.call("symbol", { symbol: sym(args.symbol) })]);
			if (!a.trade_allowed) throw new Error("Algo Trading is switched off in MT5. Click the Algo Trading button in the terminal, then try again.");
			const d = s.digits;
			let entry;
			if (type === "market") entry = side === "buy" ? s.ask : s.bid;
			else {
				entry = Number(args.price);
				if (!(entry > 0)) throw new Error("A limit or stop order needs a price");
				const ref = side === "buy" ? s.ask : s.bid;
				const ok = { "buy-limit": entry < ref, "buy-stop": entry > ref, "sell-limit": entry > ref, "sell-stop": entry < ref }[`${side}-${type}`];
				if (!ok) throw new Error(`A ${side} ${type} must be ${side === "buy" === (type === "limit") ? "below" : "above"} the current price of ${fixed(ref, d)}`);
			}
			if (side === "buy" ? sl >= entry : sl <= entry) throw new Error(`For a ${side}, the stop loss must be ${side === "buy" ? "below" : "above"} the entry of ${fixed(entry, d)}`);
			if (tp && (side === "buy" ? tp <= entry : tp >= entry)) throw new Error(`For a ${side}, the take profit must be ${side === "buy" ? "above" : "below"} the entry of ${fixed(entry, d)}`);
			const minDistance = (s.stops_level || 0) * s.point;
			if (minDistance && (Math.abs(entry - sl) < minDistance || (tp && Math.abs(tp - entry) < minDistance))) {
				throw new Error(`Your broker needs stops at least ${fixed(minDistance, d)} away from the entry`);
			}

			const sizing = positionSize({
				balance: a.balance,
				riskPct: Number(args.risk_percent) || c.tradeRiskPct,
				entry,
				stopLoss: sl,
				tickSize: s.tick_size,
				tickValue: s.tick_value,
				volumeMin: s.volume_min,
				volumeMax: s.volume_max,
				volumeStep: s.volume_step,
			});
			let volume;
			if (args.volume) {
				volume = roundDownToStep(Number(args.volume), s.volume_step);
				if (volume < s.volume_min) throw new Error(`The smallest lot size for ${s.symbol} is ${s.volume_min}`);
			} else {
				if (sizing.belowMinimum) {
					throw new Error(`Even ${s.volume_min} lots would risk ${fixed(sizing.minimumRisk, 2)} ${a.currency}, more than ${Number(args.risk_percent) || c.tradeRiskPct}% of the balance. Use a tighter stop or a bigger risk percent.`);
				}
				volume = sizing.lots;
			}
			if (volume > s.volume_max) throw new Error(`The largest lot size for ${s.symbol} is ${s.volume_max}`);
			if (volume > c.tradeMaxLot) throw new Error(`${volume} lots is above your limit of ${c.tradeMaxLot} lots (change it in settings)`);
			const riskMoney = volume * sizing.lossPerLot;
			const riskPct = (riskMoney / a.balance) * 100;
			if (riskPct > c.tradeMaxRiskPct + 1e-9) {
				throw new Error(`That would risk ${fixed(riskPct, 2)}% of the balance, above your limit of ${c.tradeMaxRiskPct}% (change it in settings)`);
			}
			const rewardMoney = tp ? (Math.abs(tp - entry) / s.tick_size) * s.tick_value * volume : 0;
			const rr = tp ? Math.abs(tp - entry) / Math.abs(entry - sl) : 0;

			const approved = await ask(`${side === "buy" ? "Buy" : "Sell"} ${s.symbol} on your ${a.mode === "real" ? "REAL MONEY" : a.mode} account?`, [
				`${side.toUpperCase()} ${volume} lots ${s.symbol} ${type === "market" ? `at market (about ${fixed(entry, d)})` : `${type} order at ${fixed(entry, d)}`}`,
				`Stop loss ${fixed(sl, d)}: risk ${fixed(riskMoney, 2)} ${a.currency} (${fixed(riskPct, 2)}% of balance)`,
				tp ? `Take profit ${fixed(tp, d)}: reward ${fixed(rewardMoney, 2)} ${a.currency} (1:${fixed(rr, 1)})` : "No take profit",
				"",
				accountLine(a),
				args.reason ? `\nWhy: ${args.reason}` : "",
			]);
			if (!approved) return "The user did not approve the trade. Nothing was sent.";
			const r = await mt5.call("place", { symbol: s.symbol, side, order_type: type, price: entry, volume, sl, tp, comment: "Klaus" });
			return type === "market"
				? `Trade placed: ${side} ${r.volume || volume} ${s.symbol} filled at ${fixed(r.price || entry, d)}, order #${r.order}. Risk ${fixed(riskMoney, 2)} ${a.currency}.`
				: `Pending ${side} ${type} placed at ${fixed(entry, d)}, order #${r.order}.`;
		},

		async modify_trade({ ticket, stop_loss, take_profit }) {
			if (stop_loss == null && take_profit == null) throw new Error("Give a new stop loss or take profit");
			const { position, order } = await findPosition(ticket);
			const item = position || order;
			if (!item) throw new Error(`No open position or pending order #${ticket}`);
			const side = position ? position.side : order.type.startsWith("buy") ? "buy" : "sell";
			const ref = position ? position.price : order.price;
			if (stop_loss != null && stop_loss !== 0 && (side === "buy" ? stop_loss >= ref : stop_loss <= ref)) {
				throw new Error(`For this ${side}, the stop loss must be ${side === "buy" ? "below" : "above"} ${ref}`);
			}
			const approved = await ask(`Change trade #${ticket}?`, [
				`${side.toUpperCase()} ${item.volume} ${item.symbol}`,
				stop_loss != null ? `Stop loss: ${item.sl || "none"} to ${stop_loss || "none"}` : "",
				take_profit != null ? `Take profit: ${item.tp || "none"} to ${take_profit || "none"}` : "",
			]);
			if (!approved) return "The user did not approve the change.";
			await mt5.call("modify", { ticket: Number(ticket), sl: stop_loss, tp: take_profit });
			return `Updated #${ticket}.`;
		},

		async close_trade({ ticket, volume }) {
			const { position } = await findPosition(ticket);
			if (!position) throw new Error(`No open position #${ticket}`);
			const lots = volume ? Math.min(Number(volume), position.volume) : position.volume;
			const approved = await ask(`Close trade #${ticket}?`, [
				`${lots === position.volume ? "Close" : `Close ${lots} of ${position.volume} lots of`} ${position.side.toUpperCase()} ${position.symbol}`,
				`Opened at ${position.open_price}, now ${position.price}`,
				`Current P/L ${position.profit >= 0 ? "+" : ""}${fixed(position.profit, 2)}`,
			]);
			if (!approved) return "The user did not approve closing the trade.";
			const r = await mt5.call("close", { ticket: Number(ticket), volume: lots });
			return `Closed ${lots} lots of #${ticket} at ${r.price}.`;
		},

		async cancel_order({ ticket }) {
			const { order } = await findPosition(ticket);
			if (!order) throw new Error(`No pending order #${ticket}`);
			const approved = await ask(`Cancel order #${ticket}?`, [`${order.type} ${order.volume} ${order.symbol} at ${order.price}`]);
			if (!approved) return "The user did not approve cancelling the order.";
			await mt5.call("cancel", { ticket: Number(ticket) });
			return `Cancelled order #${ticket}.`;
		},

		async indicator({ symbol, timeframe = "H1", name, params = {} }) {
			const def = BUILT_IN[String(name || "").toLowerCase()];
			if (!def) throw new Error(`Unknown indicator ${name}. Use run_indicator for custom ones.`);
			const p = { ...def.params, ...(params && typeof params === "object" ? params : {}) };
			const r = await mt5.call("candles", { symbol: sym(symbol), timeframe, count: 500 });
			const result = def.run(toColumns(r.candles), p);
			const shown = Object.entries(p).map(([k, v]) => `${k} ${v}`).join(", ");
			return `${String(name).toUpperCase()}${shown ? ` (${shown})` : ""} on ${r.symbol} ${timeframe}, close ${fixed(r.candles.at(-1).close, r.digits)}:\n${describeResult(result, r.candles, { digits: r.digits + 1 })}`;
		},

		async run_indicator({ symbol, timeframe = "H1", code, bars = 500 }) {
			if (!String(code || "").trim()) throw new Error("No indicator code given");
			const approved = await confirmCode({
				title: "Run this indicator code?",
				detail: `On ${sym(symbol)} ${timeframe}. It only calculates on price data and cannot touch your files or system.\n\n${String(code).slice(0, 3000)}`,
			});
			if (!approved) return "The user did not approve running the indicator code.";
			const r = await mt5.call("candles", { symbol: sym(symbol), timeframe, count: Math.max(50, Math.min(2000, Number(bars) || 500)) });
			let result;
			try {
				result = runIndicatorCode(code, r.candles);
			} catch (err) {
				return `The indicator code failed: ${err.message}. Fix it and try again.`;
			}
			return `Custom indicator on ${r.symbol} ${timeframe} (${r.candles.length} candles, latest close ${fixed(r.candles.at(-1).close, r.digits)}):\n${describeResult(result, r.candles, { digits: r.digits + 1 })}`;
		},

		async trade_history({ days = 7 }) {
			const deals = await mt5.call("history", { days });
			if (!deals.length) return `No closed trades in the last ${days} days.`;
			const total = deals.reduce((s, d) => s + d.profit, 0);
			const wins = deals.filter((d) => d.profit > 0).length;
			const lines = [
				`${deals.length} closed trades in ${days} days: ${wins} wins, ${deals.length - wins} losses, total ${total >= 0 ? "+" : ""}${fixed(total, 2)}.`,
				...deals.slice(-10).map((d) => `${d.time.slice(0, 16).replace("T", " ")} ${d.side} ${d.volume} ${d.symbol}: ${d.profit >= 0 ? "+" : ""}${fixed(d.profit, 2)}`),
			];
			return lines.join("\n");
		},
	};

	return { definitions: DEFINITIONS, handlers };
}

module.exports = { createTrading, TRADING_DEFINITIONS: DEFINITIONS, ALIASES };
