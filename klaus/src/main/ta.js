// A small Pine Script style indicator library. Every function takes and returns arrays aligned with the
// candles, with null during the warm-up bars, so translated Pine code reads almost line for line.

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function sma(src, length) {
	const out = new Array(src.length).fill(null);
	let sum = 0;
	let count = 0;
	for (let i = 0; i < src.length; i++) {
		if (isNum(src[i])) {
			sum += src[i];
			count++;
		}
		if (i >= length && isNum(src[i - length])) {
			sum -= src[i - length];
			count--;
		}
		if (i >= length - 1 && count === length) out[i] = sum / length;
	}
	return out;
}

function ema(src, length) {
	const out = new Array(src.length).fill(null);
	const k = 2 / (length + 1);
	let prev = null;
	let seed = [];
	for (let i = 0; i < src.length; i++) {
		const v = src[i];
		if (!isNum(v)) continue;
		if (prev === null) {
			seed.push(v);
			if (seed.length === length) {
				prev = seed.reduce((a, b) => a + b, 0) / length;
				out[i] = prev;
				seed = null;
			}
			continue;
		}
		prev = v * k + prev * (1 - k);
		out[i] = prev;
	}
	return out;
}

// Pine's ta.rma: Wilder's moving average.
function rma(src, length) {
	const out = new Array(src.length).fill(null);
	let prev = null;
	let seed = [];
	for (let i = 0; i < src.length; i++) {
		const v = src[i];
		if (!isNum(v)) continue;
		if (prev === null) {
			seed.push(v);
			if (seed.length === length) {
				prev = seed.reduce((a, b) => a + b, 0) / length;
				out[i] = prev;
			}
			continue;
		}
		prev = (prev * (length - 1) + v) / length;
		out[i] = prev;
	}
	return out;
}

function wma(src, length) {
	const out = new Array(src.length).fill(null);
	const denom = (length * (length + 1)) / 2;
	for (let i = length - 1; i < src.length; i++) {
		let s = 0;
		let ok = true;
		for (let j = 0; j < length; j++) {
			const v = src[i - j];
			if (!isNum(v)) {
				ok = false;
				break;
			}
			s += v * (length - j);
		}
		if (ok) out[i] = s / denom;
	}
	return out;
}

function window(src, length, fn) {
	const out = new Array(src.length).fill(null);
	for (let i = length - 1; i < src.length; i++) {
		const w = src.slice(i - length + 1, i + 1);
		if (w.every(isNum)) out[i] = fn(w);
	}
	return out;
}

const highest = (src, length) => window(src, length, (w) => Math.max(...w));
const lowest = (src, length) => window(src, length, (w) => Math.min(...w));
const stdev = (src, length) =>
	window(src, length, (w) => {
		const m = w.reduce((a, b) => a + b, 0) / w.length;
		return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
	});

const zip = (a, b, fn) => a.map((v, i) => (isNum(v) && isNum(b[i]) ? fn(v, b[i]) : null));
const change = (src, length = 1) => src.map((v, i) => (i >= length && isNum(v) && isNum(src[i - length]) ? v - src[i - length] : null));

function tr(c) {
	return c.high.map((h, i) => {
		if (i === 0) return h - c.low[i];
		return Math.max(h - c.low[i], Math.abs(h - c.close[i - 1]), Math.abs(c.low[i] - c.close[i - 1]));
	});
}

const atr = (c, length = 14) => rma(tr(c), length);

function rsi(src, length = 14) {
	const ch = change(src);
	const up = rma(ch.map((v) => (isNum(v) ? Math.max(v, 0) : null)), length);
	const down = rma(ch.map((v) => (isNum(v) ? Math.max(-v, 0) : null)), length);
	return zip(up, down, (u, d) => (d === 0 ? (u === 0 ? 50 : 100) : 100 - 100 / (1 + u / d)));
}

function macd(src, fast = 12, slow = 26, signal = 9) {
	const line = zip(ema(src, fast), ema(src, slow), (a, b) => a - b);
	const sig = ema(line, signal);
	return { macd: line, signal: sig, hist: zip(line, sig, (a, b) => a - b) };
}

function bb(src, length = 20, mult = 2) {
	const basis = sma(src, length);
	const dev = stdev(src, length);
	return { basis, upper: zip(basis, dev, (b, d) => b + mult * d), lower: zip(basis, dev, (b, d) => b - mult * d) };
}

function stoch(c, kLength = 14, kSmooth = 3, dSmooth = 3) {
	const hh = highest(c.high, kLength);
	const ll = lowest(c.low, kLength);
	const raw = c.close.map((v, i) => (isNum(hh[i]) && isNum(ll[i]) ? (hh[i] === ll[i] ? 50 : (100 * (v - ll[i])) / (hh[i] - ll[i])) : null));
	const k = sma(raw, kSmooth);
	return { k, d: sma(k, dSmooth) };
}

// Session VWAP, resetting each UTC day like TradingView's default anchor.
function vwap(c) {
	const out = [];
	let pv = 0;
	let vol = 0;
	let day = null;
	for (let i = 0; i < c.close.length; i++) {
		const d = Math.floor(c.time[i] / 86400);
		if (d !== day) {
			day = d;
			pv = 0;
			vol = 0;
		}
		const typical = (c.high[i] + c.low[i] + c.close[i]) / 3;
		const v = c.volume[i] || 1;
		pv += typical * v;
		vol += v;
		out.push(pv / vol);
	}
	return out;
}

function supertrend(c, factor = 3, atrLength = 10) {
	const a = atr(c, atrLength);
	const line = new Array(c.close.length).fill(null);
	const direction = new Array(c.close.length).fill(null);
	let upper = null;
	let lower = null;
	let dir = 1;
	for (let i = 0; i < c.close.length; i++) {
		if (!isNum(a[i])) continue;
		const hl2 = (c.high[i] + c.low[i]) / 2;
		let up = hl2 + factor * a[i];
		let lo = hl2 - factor * a[i];
		const prevClose = c.close[i - 1];
		if (upper !== null && !(up < upper || prevClose > upper)) up = upper;
		if (lower !== null && !(lo > lower || prevClose < lower)) lo = lower;
		if (upper === null) dir = 1;
		else if (line[i - 1] === upper) dir = c.close[i] > up ? -1 : 1;
		else dir = c.close[i] < lo ? 1 : -1;
		upper = up;
		lower = lo;
		line[i] = dir === -1 ? lo : up;
		direction[i] = dir;
	}
	// Pine convention: direction -1 is an uptrend (line below price), 1 a downtrend.
	return { supertrend: line, direction };
}

const crossover = (a, b) => a.map((v, i) => i > 0 && isNum(v) && isNum(b[i]) && isNum(a[i - 1]) && isNum(b[i - 1]) && v > b[i] && a[i - 1] <= b[i - 1]);
const crossunder = (a, b) => a.map((v, i) => i > 0 && isNum(v) && isNum(b[i]) && isNum(a[i - 1]) && isNum(b[i - 1]) && v < b[i] && a[i - 1] >= b[i - 1]);

const series = (n, v) => new Array(n).fill(v);

module.exports = {
	sma, ema, rma, wma, highest, lowest, stdev, change, tr, atr, rsi, macd, bb, stoch, vwap, supertrend,
	crossover, crossunder, zip, series, isNum,
};
