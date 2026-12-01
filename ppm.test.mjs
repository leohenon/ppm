import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const NOT_A_PACKAGE = "https://example.invalid/ppm/not-a-package";

test("palette and local package management through /ppm", { timeout: 30_000 }, async (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "ppm-")));
	const cwd = join(root, "project");
	const agentDir = join(root, "agent");
	mkdirSync(join(cwd, "fixture package"), { recursive: true });
	mkdirSync(agentDir);
	writeFileSync(join(cwd, "fixture package", "package.json"), '{"name":"ppm-fixture"}\n');
	mkdirSync(join(cwd, "fixture package", "prompts"));
	writeFileSync(join(cwd, "fixture package", "prompts", "hi.md"), "Say hi.\n");
	const repo = join(root, "repo");
	mkdirSync(repo);
	writeFileSync(join(repo, "README"), "Hello\n");
	writeFileSync(join(root, ".gitconfig"), `[user]\n\tname = ppm\n\temail = ppm@example.invalid\n[url "file://${repo}"]\n\tinsteadOf = ${NOT_A_PACKAGE}\n`);
	for (const args of [["init", "-q"], ["add", "."], ["commit", "-qm", "init"]]) execFileSync("git", args, { cwd: repo, env: { ...process.env, HOME: root } });

	const pi = spawn("pi", ["--mode", "rpc", "--no-session", "--no-extensions", "--no-mcp", "-e", fileURLToPath(new URL(".", import.meta.url)), "-e", fileURLToPath(new URL("./palette.selftest.ts", import.meta.url))], {
		cwd,
		env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
		stdio: ["pipe", "pipe", "inherit"],
	});
	t.after(() => {
		pi.kill();
		rmSync(root, { recursive: true, force: true });
	});
	const send = (msg) => pi.stdin.write(`${JSON.stringify(msg)}\n`);
	const lines = createInterface({ input: pi.stdout })[Symbol.asyncIterator]();
	async function next(match) {
		for (;;) {
			const { value, done } = await lines.next();
			assert.ok(!done, "Pi exited before responding");
			const event = JSON.parse(value);
			assert.notEqual(event.type, "extension_error", JSON.stringify(event));
			if (match(event)) return event;
			assert.notEqual(event.method, "notify", JSON.stringify(event));
		}
	}
	async function dialog(title, answer) {
		const req = await next((e) => e.type === "extension_ui_request" && ["select", "input", "confirm"].includes(e.method));
		assert.match(req.title, title);
		if (req.options && answer.value) assert.ok(req.options.includes(answer.value));
		send({ type: "extension_ui_response", id: req.id, ...answer });
	}
	const open = () => send({ type: "prompt", message: "/ppm" });
	const done = async () => {
		const result = await next((e) => e.type === "response" && e.command === "prompt");
		assert.equal(result.success, true, JSON.stringify(result));
		assert.equal(result.data.disposition, "handled");
	};
	async function ran(status, ...messages) {
		const working = await next((e) => e.method === "setStatus" && e.statusText);
		assert.equal(working.statusText, status);
		let last;
		for (const message of messages) assert.equal((last = await next((e) => e.method === "notify")).message, message);
		await done();
		return last.notifyType;
	}
	const installed = () => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).packages;

	send({ type: "prompt", message: "/ppm-selftest" });
	const selftest = await next((e) => e.method === "notify");
	assert.equal(selftest.message, "palette ok");
	await done();

	open();
	await dialog(/^Packages/, { value: "+ Install package" });
	await dialog(/^Package source/, { value: "./fixture package" });
	await dialog(/^Install package/, { confirmed: true });
	assert.equal(await ran("Installing ./fixture package…", "reloaded", "Installed ./fixture package"), "info");
	assert.deepEqual(installed(), ["../project/fixture package"]);

	open();
	await dialog(/^Packages/, { value: "+ Install package" });
	await dialog(/^Package source/, { value: NOT_A_PACKAGE });
	await dialog(/^Install package/, { confirmed: true });
	assert.equal(await ran(`Installing ${NOT_A_PACKAGE}…`, "reloaded", `Installed ${NOT_A_PACKAGE}, but Pi found nothing to load in it`), "warning");
	open();
	await dialog(/^Packages/, { value: `2. ${NOT_A_PACKAGE}` });
	await dialog(/^Remove package/, { confirmed: true });
	await ran(`Uninstalling ${NOT_A_PACKAGE}…`, "reloaded", `Removed ${NOT_A_PACKAGE}`);
	assert.deepEqual(installed(), ["../project/fixture package"]);

	open();
	await dialog(/^Packages/, { value: "↑ Update all packages" });
	await dialog(/^Update packages/, { confirmed: true });
	await ran("Updating packages…", "Skipped package updates (offline mode)");

	open();
	await dialog(/^Packages/, { value: "1. ../project/fixture package" });
	await dialog(/^Remove package/, { confirmed: false });
	await done();
	assert.deepEqual(installed(), ["../project/fixture package"]);

	open();
	await dialog(/^Packages/, { value: "1. ../project/fixture package" });
	await dialog(/^Remove package/, { confirmed: true });
	await ran("Uninstalling ../project/fixture package…", "reloaded", `Removed ${join(cwd, "fixture package")}`);
	assert.deepEqual(installed(), []);
});
