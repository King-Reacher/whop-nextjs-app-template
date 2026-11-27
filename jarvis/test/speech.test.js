const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanTranscript, matchWakeWord } = require("../src/main/speech");

test("wake word starts a command and keeps the rest", () => {
	assert.deepEqual(matchWakeWord("Jarvis, open Spotify."), { woke: true, command: "open Spotify." });
	assert.deepEqual(matchWakeWord("Hey Jarvis what's the time"), { woke: true, command: "what's the time" });
	assert.deepEqual(matchWakeWord("Jarvis."), { woke: true, command: "" });
});

test("common mishearings of Jarvis still wake it", () => {
	assert.equal(matchWakeWord("Jervis open chrome").woke, true);
	assert.equal(matchWakeWord("travis, search the news").woke, true);
});

test("ordinary speech does not wake it", () => {
	assert.equal(matchWakeWord("I was talking to my friend").woke, false);
	assert.equal(matchWakeWord("jarvisness is not a word").woke, false);
});

test("custom wake words work", () => {
	assert.deepEqual(matchWakeWord("Friday, play music", "friday"), { woke: true, command: "play music" });
});

test("cleanTranscript drops silence markers and Whisper hallucinations", () => {
	assert.equal(cleanTranscript(" [BLANK_AUDIO] "), "");
	assert.equal(cleanTranscript("Thank you."), "");
	assert.equal(cleanTranscript("..."), "");
	assert.equal(cleanTranscript("  open   the   browser "), "open the browser");
	assert.equal(cleanTranscript("(music) play some jazz"), "play some jazz");
});
