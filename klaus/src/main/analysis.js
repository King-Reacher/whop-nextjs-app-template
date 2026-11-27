function ema(values, period) {
	if (values.length < period) return [];
	const k = 2 / (period + 1);
	const out = new Array(values.length).fill(null);
	let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
	out[period - 1] = prev;
	for (let i = period; i < values.length; i++) {
		prev = values[i] * k + prev * (1 - k);
		out[i] = prev;
	}
	return out;
}

// Wilder's smoothing, the same as MT5's built-in RSI.
function rsi(closes, period = 14) {
	if (closes.length <= period) return null;
	let gain = 0;
	let loss = 0;
	for (let i = 1; i <= period; i++) {
		const d = closes[i] - closes[i - 1];
		if (d > 0) gain += d;
		else loss -= d;
	}
	gain /= period;
	loss /= period;
	for (let i = period + 1; i < closes.length; i++) {
		const d = closes[i] - closes[i - 1];
		gain = (gain * (period - 1) + Math.max(d, 0)) / period;
		loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
	}
	if (loss === 0) return gain === 0 ? 50 : 100;
	return 100 - 100 / (1 + gain / loss);
}

function atr(candles, period = 14) {
	if (candles.length <= period) return null;
	const tr = candles.slice(1).map((c, i) => {
		const prevClose = candles[i].close;
		return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
	});
	let value = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
	for (let i = period; i < tr.length; i++) value = (value * (period - 1) + tr[i]) / period;
	return value;
}

function swings(candles, left = 3, right = 3) {
	const highs = [];
	const lows = [];
	for (let i = left; i < candles.length - right; i++) {
		const c = candles[i];
		let isHigh = true;
		let isLow = true;
		for (let j = i - left; j <= i + right; j++) {
			if (j === i) continue;
			if (candles[j].high >= c.high) isHigh = false;
			if (candles[j].low <= c.low) isLow = false;
		}
		if (isHigh) highs.push({ price: c.high, time: c.time });
		if (isLow) lows.push({ price: c.low, time: c.time });
	}
	return { highs, lows };
}

// Merge nearby swing points into levels; a level touched more often is stronger.
function levels(points, tolerance) {
	const sorted = points.map((p) => p.price).sort((a, b) => a - b);
	const zones = [];
	for (const p of sorted) {
		const z = zones.at(-1);
		if (z && p - z.prices.at(-1) <= tolerance) z.prices.push(p);
		else zones.push({ prices: [p] });
	}
	return zones.map((z) => ({ price: z.prices.reduce((a, b) => a + b, 0) / z.prices.length, touches: z.prices.length }));
}

function trendOf(candles) {
	const closes = candles.map((c) => c.close);
	const last = closes.at(-1);
	const e20 = ema(closes, 20).at(-1);
	const e50 = ema(closes, 50).at(-1);
	const e200 = closes.length >= 200 ? ema(closes, 200).at(-1) : null;
	const e20prev = ema(closes, 20).at(-6);
	let score = 0;
	if (e50 != null) score += last > e50 ? 1 : -1;
	if (e200 != null) score += last > e200 ? 1 : -1;
	if (e20 != null && e50 != null) score += e20 > e50 ? 1 : -1;
	if (e20 != null && e20prev != null) score += e20 > e20prev ? 1 : -1;
	const label = score >= 3 ? "strong uptrend" : score >= 1 ? "leaning up" : score <= -3 ? "strong downtrend" : score <= -1 ? "leaning down" : "sideways";
	return { label, score, ema20: e20, ema50: e50, ema200: e200 };
}

function session(date = new Date()) {
	const h = date.getUTCHours();
	const day = date.getUTCDay();
	if (day === 6 || (day === 0 && h < 22) || (day === 5 && h >= 21)) return "weekend, market closed";
	if (h >= 12 && h < 16) return "London and New York overlap";
	if (h >= 7 && h < 12) return "London session";
	if (h >= 16 && h < 21) return "New York session";
	return "Asian session";
}

function fmt(n, digits) {
	return n == null || !Number.isFinite(n) ? "n/a" : n.toFixed(digits);
}

function summarise({ symbol, digits = 2, price, spread, frames, daily, now = new Date() }) {
	const lines = [`${symbol} at ${fmt(price, digits)}${spread != null ? ` (spread ${spread} points)` : ""}. ${session(now)}.`];
	for (const [tf, candles] of Object.entries(frames)) {
		if (!candles || candles.length < 30) continue;
		const t = trendOf(candles);
		const r = rsi(candles.map((c) => c.close));
		const a = atr(candles);
		const rsiNote = r == null ? "" : r >= 70 ? " overbought" : r <= 30 ? " oversold" : "";
		lines.push(
			`${tf}: ${t.label}. EMA20 ${fmt(t.ema20, digits)}, EMA50 ${fmt(t.ema50, digits)}${t.ema200 != null ? `, EMA200 ${fmt(t.ema200, digits)}` : ""}. RSI ${fmt(r, 1)}${rsiNote}. ATR ${fmt(a, digits)}.`,
		);
	}
	const base = frames.H1 || Object.values(frames).find((c) => c && c.length > 50);
	if (base) {
		const a = atr(base) || 0;
		const { highs, lows } = swings(base.slice(-200));
		const tol = a * 0.3;
		const above = levels(highs, tol)
			.filter((l) => l.price > price)
			.sort((x, y) => x.price - y.price)
			.slice(0, 3);
		const below = levels(lows, tol)
			.filter((l) => l.price < price)
			.sort((x, y) => y.price - x.price)
			.slice(0, 3);
		const show = (ls) => ls.map((l) => `${fmt(l.price, digits)}${l.touches > 1 ? ` (${l.touches} touches)` : ""}`).join(", ") || "none nearby";
		lines.push(`Resistance above: ${show(above)}.`, `Support below: ${show(below)}.`);
	}
	if (daily && daily.length >= 2) {
		const prev = daily.at(-2);
		const today = daily.at(-1);
		lines.push(
			`Previous day high ${fmt(prev.high, digits)}, low ${fmt(prev.low, digits)}. Today so far: high ${fmt(today.high, digits)}, low ${fmt(today.low, digits)}, range ${fmt(today.high - today.low, digits)} vs average daily range ${fmt(atr(daily), digits)}.`,
		);
	}
	return lines.join("\n");
}

function roundDownToStep(value, step) {
	const decimals = (String(step).split(".")[1] || "").length;
	return Number((Math.floor(value / step + 1e-9) * step).toFixed(decimals));
}

// Lot size so that hitting the stop loses riskPct of the balance, using the broker's own tick value.
function positionSize({ balance, riskPct, entry, stopLoss, tickSize, tickValue, volumeMin, volumeMax, volumeStep }) {
	const distance = Math.abs(entry - stopLoss);
	if (!(distance > 0)) throw new Error("The stop loss must be away from the entry price");
	if (!(tickSize > 0) || !(tickValue > 0)) throw new Error("The broker did not give tick size and value for this symbol");
	const lossPerLot = (distance / tickSize) * tickValue;
	const riskMoney = (balance * riskPct) / 100;
	let lots = roundDownToStep(riskMoney / lossPerLot, volumeStep);
	if (volumeMax) lots = Math.min(lots, volumeMax);
	const belowMinimum = lots < volumeMin;
	return {
		lots: belowMinimum ? 0 : lots,
		belowMinimum,
		lossPerLot,
		riskMoney: belowMinimum ? 0 : lots * lossPerLot,
		minimumRisk: volumeMin * lossPerLot,
	};
}

module.exports = { ema, rsi, atr, swings, levels, trendOf, session, summarise, positionSize, roundDownToStep };
