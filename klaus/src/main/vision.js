function stripThink(text) {
	return String(text || "")
		.replace(/<think>[\s\S]*?<\/think>/g, "")
		.trim();
}

async function askVision({ config, prompt, imageBase64, fetchImpl = globalThis.fetch, signal }) {
	const model = config.visionModel;
	let res;
	try {
		res = await fetchImpl(`${config.ollamaUrl.replace(/\/$/, "")}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model,
				messages: [{ role: "user", content: prompt, images: [imageBase64] }],
				stream: false,
				keep_alive: "10m",
				options: { temperature: 0.1, num_ctx: 8192 },
			}),
			signal,
		});
	} catch {
		throw new Error(`Can't reach Ollama at ${config.ollamaUrl}`);
	}
	if (!res.ok) {
		let detail = "";
		try {
			detail = (await res.json()).error || "";
		} catch {}
		if (res.status === 404 || /not found/i.test(detail)) {
			throw new Error(`To see the screen I need a vision model. Run: ollama pull ${model}`);
		}
		throw new Error(detail || `Vision model returned HTTP ${res.status}`);
	}
	const data = await res.json();
	return stripThink(data.message?.content);
}

// Vision models answer in several shapes: {"x":..,"y":..}, a bbox_2d box, or a 0 to 1000 grid. Map all of them to image pixels.
function parsePoint(text, width, height) {
	const s = String(text || "");
	let x = null;
	let y = null;
	const json = s.match(/\{[\s\S]*?\}/);
	if (json) {
		try {
			const o = JSON.parse(json[0]);
			const box = o.bbox_2d || o.bbox || o.box;
			if (Array.isArray(box) && box.length === 4) {
				x = (Number(box[0]) + Number(box[2])) / 2;
				y = (Number(box[1]) + Number(box[3])) / 2;
			} else if (o.x === null || o.y === null) {
				return null;
			} else if (o.x !== undefined && o.y !== undefined) {
				x = Number(o.x);
				y = Number(o.y);
			}
		} catch {}
	}
	if (x === null) {
		const box = s.match(/\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]/);
		const pair = s.match(/\(?\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)?/);
		if (box) {
			x = (Number(box[1]) + Number(box[3])) / 2;
			y = (Number(box[2]) + Number(box[4])) / 2;
		} else if (pair) {
			x = Number(pair[1]);
			y = Number(pair[2]);
		}
	}
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	if (x <= 1 && y <= 1) {
		x *= width;
		y *= height;
	} else if ((x > width * 1.02 || y > height * 1.02) && x <= 1000 && y <= 1000) {
		x = (x / 1000) * width;
		y = (y / 1000) * height;
	}
	if (x < 0 || y < 0 || x > width * 1.02 || y > height * 1.02) return null;
	return { x: Math.min(x, width - 1), y: Math.min(y, height - 1) };
}

module.exports = { askVision, parsePoint };
