const PALETTE = {
	idle: [56, 217, 255],
	listening: [61, 245, 176],
	transcribing: [120, 200, 255],
	thinking: [255, 181, 71],
	speaking: [56, 217, 255],
	error: [255, 84, 112],
};

const SPEED = { idle: 0.25, listening: 0.6, transcribing: 0.8, thinking: 1.6, speaking: 0.7, error: 0.2 };

export function createOrb(canvas) {
	const ctx = canvas.getContext("2d");
	const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	let state = "idle";
	let level = 0;
	let smooth = 0;
	let color = [...PALETTE.idle];
	let spin = 0;
	let last = performance.now();
	let dpr = 1;
	let w = 0;
	let h = 0;

	const particles = Array.from({ length: 70 }, () => ({
		a: Math.random() * Math.PI * 2,
		r: 0.55 + Math.random() * 0.5,
		s: (Math.random() * 0.4 + 0.1) * (Math.random() < 0.5 ? -1 : 1),
		size: Math.random() * 1.6 + 0.4,
	}));

	function resize() {
		dpr = Math.min(window.devicePixelRatio || 1, 2);
		w = canvas.clientWidth;
		h = canvas.clientHeight;
		canvas.width = Math.max(1, Math.floor(w * dpr));
		canvas.height = Math.max(1, Math.floor(h * dpr));
	}
	new ResizeObserver(resize).observe(canvas);
	resize();

	const rgba = (a) => `rgba(${color[0] | 0}, ${color[1] | 0}, ${color[2] | 0}, ${a})`;

	function ring(cx, cy, r, width, alpha, start, len, dash) {
		ctx.beginPath();
		ctx.lineWidth = width;
		ctx.strokeStyle = rgba(alpha);
		ctx.setLineDash(dash || []);
		ctx.arc(cx, cy, r, start, start + len);
		ctx.stroke();
		ctx.setLineDash([]);
	}

	function ticks(cx, cy, r, count, lenOuter, alpha, rot) {
		ctx.lineWidth = 1;
		ctx.strokeStyle = rgba(alpha);
		ctx.beginPath();
		for (let i = 0; i < count; i++) {
			const a = rot + (i / count) * Math.PI * 2;
			const l = i % 5 === 0 ? lenOuter : lenOuter * 0.45;
			ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
			ctx.lineTo(cx + Math.cos(a) * (r + l), cy + Math.sin(a) * (r + l));
		}
		ctx.stroke();
	}

	function frame(now) {
		const dt = Math.min(0.05, (now - last) / 1000);
		last = now;
		const target = PALETTE[state] || PALETTE.idle;
		for (let i = 0; i < 3; i++) color[i] += (target[i] - color[i]) * Math.min(1, dt * 4);

		let drive = level;
		if (state === "speaking") drive = 0.35 + 0.25 * Math.sin(now / 90) * Math.sin(now / 230) + Math.random() * 0.12;
		if (state === "thinking") drive = 0.25 + 0.1 * Math.sin(now / 200);
		smooth += (drive - smooth) * Math.min(1, dt * 10);
		if (!reduced) spin += dt * (SPEED[state] || 0.3);

		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		const cx = w / 2;
		const cy = h / 2 - Math.min(h * 0.04, 24);
		const R = Math.min(w, h) * 0.34;

		const glow = ctx.createRadialGradient(cx, cy, R * 0.05, cx, cy, R * 1.5);
		glow.addColorStop(0, rgba(0.22 + smooth * 0.25));
		glow.addColorStop(0.45, rgba(0.06 + smooth * 0.06));
		glow.addColorStop(1, rgba(0));
		ctx.fillStyle = glow;
		ctx.fillRect(0, 0, w, h);

		ticks(cx, cy, R * 1.12, 120, R * 0.05, 0.22, spin * 0.2);
		ring(cx, cy, R * 1.08, 1, 0.18, 0, Math.PI * 2);
		ring(cx, cy, R * 1.0, 2.2, 0.75, spin * 0.6, Math.PI * 0.55);
		ring(cx, cy, R * 1.0, 2.2, 0.75, spin * 0.6 + Math.PI, Math.PI * 0.55);
		ring(cx, cy, R * 0.9, 1.2, 0.35, -spin * 0.9, Math.PI * 1.4, [3, 6]);
		ring(cx, cy, R * 0.8, 6, 0.12, 0, Math.PI * 2);
		ring(cx, cy, R * 0.8, 6, 0.55, spin * 1.3, Math.PI * (0.2 + smooth * 0.6));
		ring(cx, cy, R * 0.8, 6, 0.3, spin * 1.3 + Math.PI * 1.1, Math.PI * 0.25);
		ticks(cx, cy, R * 0.66, 60, R * 0.035, 0.3, -spin * 0.5);

		for (const p of particles) {
			if (!reduced) p.a += p.s * dt * (SPEED[state] || 0.3);
			const pr = R * (p.r + smooth * 0.08 * Math.sin(now / 300 + p.a * 3));
			ctx.beginPath();
			ctx.fillStyle = rgba(0.35 + 0.4 * Math.abs(Math.sin(p.a * 2)));
			ctx.arc(cx + Math.cos(p.a) * pr, cy + Math.sin(p.a) * pr, p.size, 0, Math.PI * 2);
			ctx.fill();
		}

		const bars = 64;
		ctx.lineWidth = 2;
		ctx.lineCap = "round";
		for (let i = 0; i < bars; i++) {
			const a = (i / bars) * Math.PI * 2 + spin * 0.1;
			const wave = 0.5 + 0.5 * Math.sin(i * 0.9 + now / 140) * Math.cos(i * 0.37 - now / 260);
			const len = R * (0.03 + smooth * 0.16 * wave);
			const r0 = R * 0.5;
			ctx.strokeStyle = rgba(0.35 + smooth * 0.6);
			ctx.beginPath();
			ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
			ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
			ctx.stroke();
		}

		const coreR = R * (0.34 + smooth * 0.06 + (reduced ? 0 : 0.012 * Math.sin(now / 700)));
		const core = ctx.createRadialGradient(cx - coreR * 0.25, cy - coreR * 0.3, coreR * 0.05, cx, cy, coreR);
		core.addColorStop(0, "rgba(255, 255, 255, 0.95)");
		core.addColorStop(0.25, rgba(0.9));
		core.addColorStop(0.7, rgba(0.35));
		core.addColorStop(1, rgba(0.02));
		ctx.fillStyle = core;
		ctx.beginPath();
		ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
		ctx.fill();

		ctx.strokeStyle = rgba(0.6);
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.arc(cx, cy, coreR * 1.1, 0, Math.PI * 2);
		ctx.stroke();

		requestAnimationFrame(frame);
	}
	requestAnimationFrame(frame);

	return {
		setState(next) {
			state = PALETTE[next] ? next : "idle";
		},
		setLevel(v) {
			level = Math.max(0, Math.min(1, v));
		},
	};
}
