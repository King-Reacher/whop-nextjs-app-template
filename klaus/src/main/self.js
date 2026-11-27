const fs = require("node:fs");
const path = require("node:path");

const slug = (s) =>
	String(s || "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);

function createSkills(dir) {
	fs.mkdirSync(dir, { recursive: true });
	const file = (name) => path.join(dir, `${slug(name)}.md`);

	function list() {
		return fs
			.readdirSync(dir)
			.filter((f) => f.endsWith(".md"))
			.map((f) => {
				const text = fs.readFileSync(path.join(dir, f), "utf8");
				const name = (text.match(/^# (.+)$/m) || [])[1] || f.replace(/\.md$/, "");
				const description = (text.match(/^> (.+)$/m) || [])[1] || "";
				return { id: f.replace(/\.md$/, ""), name, description };
			})
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	return {
		list,
		save(name, description, steps) {
			if (!slug(name)) throw new Error("A skill needs a name");
			if (!String(steps || "").trim()) throw new Error("A skill needs its steps");
			const existed = fs.existsSync(file(name));
			fs.writeFileSync(file(name), `# ${String(name).trim()}\n> ${String(description || "").trim()}\n\n${String(steps).trim()}\n`);
			return existed ? `Updated the skill "${name}".` : `Learned a new skill: "${name}".`;
		},
		read(name) {
			const exact = file(name);
			if (fs.existsSync(exact)) return fs.readFileSync(exact, "utf8");
			const hit = list().find((s) => s.name.toLowerCase().includes(String(name).toLowerCase()));
			if (!hit) throw new Error(`No skill called "${name}"`);
			return fs.readFileSync(path.join(dir, `${hit.id}.md`), "utf8");
		},
		remove(name) {
			const hit = list().find((s) => s.id === slug(name) || s.name.toLowerCase() === String(name).toLowerCase());
			if (!hit) throw new Error(`No skill called "${name}"`);
			fs.rmSync(path.join(dir, `${hit.id}.md`));
			return `Forgot the skill "${hit.name}".`;
		},
		prompt() {
			const all = list();
			if (!all.length) return "";
			return `\n\nSkills you have learned (load the full steps with use_skill before doing one):\n${all.map((s) => `- ${s.name}: ${s.description}`).join("\n")}`;
		},
	};
}

const SELF_PARTS = ["src", "test", "package.json", "README.md"];

function copyInto(from, to) {
	fs.cpSync(from, to, { recursive: true, filter: (p) => !p.includes(`${path.sep}node_modules`) && !p.includes("__pycache__") });
}

// Klaus editing its own code: only when running from source, always after a backup, with tests to check
// the change and a one-step rollback.
function createSelf({ appDir, backupDir, isPackaged, runTests, restart, approve, now = () => new Date() }) {
	let backedUpThisTask = false;

	const isOwnFile = (file) => {
		const rel = path.relative(appDir, path.resolve(file));
		return !rel.startsWith("..") && !path.isAbsolute(rel) && !rel.startsWith("node_modules");
	};

	function backups() {
		if (!fs.existsSync(backupDir)) return [];
		return fs
			.readdirSync(backupDir)
			.filter((d) => fs.existsSync(path.join(backupDir, d, "package.json")))
			.sort();
	}

	function backup(label = "") {
		const id = `${now().toISOString().replace(/[:.]/g, "-")}${label ? `-${slug(label)}` : ""}`;
		const target = path.join(backupDir, id);
		fs.mkdirSync(target, { recursive: true });
		for (const part of SELF_PARTS) {
			const src = path.join(appDir, part);
			if (fs.existsSync(src)) copyInto(src, path.join(target, part));
		}
		const all = backups();
		for (const old of all.slice(0, Math.max(0, all.length - 10))) fs.rmSync(path.join(backupDir, old), { recursive: true, force: true });
		backedUpThisTask = true;
		return id;
	}

	const definitions = [
		{
			name: "klaus_source",
			description:
				"Where your own source code is and how it is laid out, so you can improve yourself. Read it before changing your own code.",
			parameters: { type: "object", properties: {} },
		},
		{
			name: "backup_self",
			description: "Back up your own source code. Required before you edit any of your own files.",
			parameters: { type: "object", properties: { label: { type: "string", description: "What you are about to change" } } },
		},
		{
			name: "test_self",
			description: "Run your own test suite after changing your code, to make sure nothing broke.",
			parameters: { type: "object", properties: {} },
		},
		{
			name: "rollback_self",
			description: "Undo changes to your own code by restoring the latest backup (or a named one).",
			parameters: { type: "object", properties: { backup: { type: "string" } } },
		},
		{
			name: "restart_self",
			description: "Restart Klaus so changes to your own code take effect. Only after test_self passes.",
			parameters: { type: "object", properties: {} },
		},
	];

	const handlers = {
		async klaus_source() {
			if (isPackaged) {
				return "I'm running as an installed app, so my code is sealed and I can't change it. I can still learn skills with save_skill. To let me improve my code, run me from the source folder with npm start.";
			}
			const tree = [];
			for (const dir of ["src/main", "src/renderer", "test"]) {
				const full = path.join(appDir, dir);
				if (fs.existsSync(full)) tree.push(`${dir}/: ${fs.readdirSync(full).filter((f) => !f.startsWith(".")).join(", ")}`);
			}
			return [
				`My source code is in ${appDir}`,
				...tree,
				"How I am built: src/main/main.js starts the app and wires everything; agent.js is my thinking loop and system prompt; tools.js, coding.js, trading.js and self.js define my tools (a definition plus a handler each); input.js controls keyboard and mouse; providers.js talks to the AI models; src/renderer/ is my interface (index.html, styles.css, app.js).",
				"To add a tool: add its definition and handler next to similar ones, then add a test in test/.",
				"Steps: backup_self, view_code, edit_file, test_self, then restart_self only if the tests pass. If they fail, fix it or rollback_self.",
				`Backups: ${backups().slice(-3).join(", ") || "none yet"}`,
			].join("\n");
		},
		async backup_self({ label }) {
			if (isPackaged) throw new Error("Installed apps can't change their own code");
			return `Backed up my code as ${backup(label)}.`;
		},
		async test_self() {
			if (isPackaged) throw new Error("Installed apps can't run their own tests");
			const r = await runTests();
			const tail = (r.stdout + r.stderr).trim().split("\n").filter((l) => /^(not ok|# (tests|pass|fail))|Error|expected|actual/.test(l)).slice(-25).join("\n");
			return r.code === 0 ? `All tests pass.\n${tail}` : `Tests FAILED (code ${r.code}). Fix the problem or rollback_self.\n${tail}`;
		},
		async rollback_self({ backup: name }) {
			const all = backups();
			const pick = name ? all.find((b) => b.includes(name)) : all.at(-1);
			if (!pick) throw new Error("There is no backup to restore");
			const ok = await approve("Undo changes to Klaus's code?", `Restore the backup ${pick}`);
			if (!ok) return "The user declined the rollback.";
			for (const part of SELF_PARTS) {
				const from = path.join(backupDir, pick, part);
				if (!fs.existsSync(from)) continue;
				const to = path.join(appDir, part);
				fs.rmSync(to, { recursive: true, force: true });
				copyInto(from, to);
			}
			return `Restored ${pick}. Restart me to load it.`;
		},
		async restart_self() {
			const ok = await approve("Restart Klaus?", "To load the changes to my code.");
			if (!ok) return "The user declined the restart.";
			setTimeout(restart, 1500);
			return "Restarting in a moment.";
		},
	};

	return {
		definitions,
		handlers,
		isOwnFile,
		backups,
		beginTask() {
			backedUpThisTask = false;
		},
		// Called before any file write: own files may only change after a backup in this request.
		guardWrite(file) {
			if (!isOwnFile(file)) return;
			if (isPackaged) throw new Error("I'm an installed app, so I can't change my own code");
			if (!backedUpThisTask) throw new Error("That is my own code. Call backup_self first, then try again.");
		},
	};
}

function createSkillTools(skills) {
	return {
		definitions: [
			{
				name: "save_skill",
				description:
					"Learn a reusable skill: save the exact steps for a task you worked out, so you do it right next time. Use after finishing something new that took several steps, or when the user teaches you how they like something done.",
				parameters: {
					type: "object",
					properties: {
						name: { type: "string" },
						description: { type: "string", description: "One line: when to use it" },
						steps: { type: "string", description: "Numbered steps, including tool names and any gotchas" },
					},
					required: ["name", "description", "steps"],
				},
			},
			{
				name: "use_skill",
				description: "Load the full steps of a skill you learned earlier.",
				parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
			},
			{
				name: "forget_skill",
				description: "Delete a skill.",
				parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
			},
		],
		handlers: {
			async save_skill({ name, description, steps }) {
				return skills.save(name, description, steps);
			},
			async use_skill({ name }) {
				return skills.read(name);
			},
			async forget_skill({ name }) {
				return skills.remove(name);
			},
		},
	};
}

module.exports = { createSkills, createSkillTools, createSelf };
