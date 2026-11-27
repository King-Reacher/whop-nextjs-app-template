const { contextBridge, ipcRenderer } = require("electron");

function on(channel, fn) {
	const handler = (_e, payload) => fn(payload);
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("klaus", {
	ask: (text) => ipcRenderer.invoke("agent:ask", text),
	stop: () => ipcRenderer.invoke("agent:stop"),
	transcribe: (samples, opts) => ipcRenderer.invoke("speech:transcribe", samples.slice().buffer, opts),
	preloadSpeech: () => ipcRenderer.invoke("speech:preload"),
	getConfig: () => ipcRenderer.invoke("config:get"),
	setConfig: (patch) => ipcRenderer.invoke("config:set", patch),
	listModels: () => ipcRenderer.invoke("models:list"),
	listMemory: () => ipcRenderer.invoke("memory:list"),
	forgetMemory: (n) => ipcRenderer.invoke("memory:forget", n),
	getHistory: () => ipcRenderer.invoke("history:get"),
	clearHistory: () => ipcRenderer.invoke("history:clear"),
	systemStats: () => ipcRenderer.invoke("system:stats"),
	replyConfirm: (id, approved) => ipcRenderer.send("confirm:reply", { id, approved }),
	windowAction: (action) => ipcRenderer.send("window:action", action),
	onEvent: (fn) => on("agent:event", fn),
	onConfirm: (fn) => on("confirm:request", fn),
	onConfirmClosed: (fn) => on("confirm:closed", fn),
	onSpeechStatus: (fn) => on("speech:status", fn),
	onPushToTalk: (fn) => on("voice:push-to-talk", fn),
	onReminder: (fn) => on("reminder", fn),
	onConfigChanged: (fn) => on("config:changed", fn),
	onMemoryChanged: (fn) => on("memory:changed", fn),
	onHistoryCleared: (fn) => on("history:cleared", fn),
	upgradeBrain: () => ipcRenderer.invoke("brain:upgrade"),
	brainStatus: () => ipcRenderer.invoke("brain:status"),
	onBrainProgress: (fn) => on("brain:progress", fn),
});
