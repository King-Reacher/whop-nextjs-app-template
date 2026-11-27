const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanTranscript, matchWakeWord } = require("../src/main/speech");

test("wake word starts a command and keeps the rest", () => {
	assert.deepEqual(matchWakeWord("Mixaze, open Spotify."), { woke: true, command: "open Spotify." });
	assert.deepEqual(matchWakeWord("Hey Mixaze what's the time"), { woke: true, command: "what's the time" });
	assert.deepEqual(matchWakeWord("Mixaze."), { woke: true, command: "" });
});

test("the ways Whisper misspells Mixaze still wake it", () => {
	for (const heard of ["Mix Haze, open Chrome", "Mixase open Chrome", "Mix ace, open Chrome", "Mixays open Chrome", "Mixes, open Chrome", "Mexase open Chrome"]) {
		assert.deepEqual(matchWakeWord(heard), { woke: true, command: "open Chrome" }, heard);
	}
});

test("ordinary speech does not wake it", () => {
	for (const said of [
		"I was talking to my friend",
		"She mixes the paint every morning",
		"I mixed it up yesterday",
		"Let's go to Mexico next year",
		"The music is too loud",
		"Make it a little hazy",
	]) {
		assert.equal(matchWakeWord(said).woke, false, said);
	}
});

test("other wake words work, with their own mishearings", () => {
	assert.deepEqual(matchWakeWord("Friday, play music", "friday"), { woke: true, command: "play music" });
	assert.deepEqual(matchWakeWord("Jervis open chrome", "jarvis"), { woke: true, command: "open chrome" });
	assert.equal(matchWakeWord("jarvisness is not a word", "jarvis").woke, false);
});

test("cleanTranscript drops silence markers and Whisper hallucinations", () => {
	assert.equal(cleanTranscript(" [BLANK_AUDIO] "), "");
	assert.equal(cleanTranscript("Thank you."), "");
	assert.equal(cleanTranscript("..."), "");
	assert.equal(cleanTranscript("  open   the   browser "), "open the browser");
	assert.equal(cleanTranscript("(music) play some jazz"), "play some jazz");
});
