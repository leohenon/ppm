import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { gitSource, parseCatalog, searchCatalog } from "./catalog.ts";
import { installedNames, summary } from "./ppm.ts";
import { PackagePalette, type CatalogSearch, type PackageRow, type PaletteRequest } from "./palette.ts";

const ESC = "\x1b";
const ENTER = "\r";
const TAB = "\t";
const plain = (_token: string, text: string) => text;
const theme = { fg: plain, bg: plain, bold: (text: string) => text, style: (text: string) => text } as unknown as Theme;
const pkg = (name: string, kind: PackageRow["kind"]): PackageRow =>
	({ name, kind, source: `${kind}:${name}`, description: `About ${name}`, version: "1.0.0", path: `/pkgs/${name}` });

const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const catalog: CatalogSearch = async (query, from) => ({
	...(query ? {} : { total: 120 }),
	...(!query && from + 50 < 120 ? { next: from + 50 } : {}),
	rows: Array.from({ length: query ? 1 : Math.min(50, 120 - from) }, (_, i) => {
		const name = query ? `found-${query}` : from + i === 1 ? "bravo" : `pkg${from + i}`;
		return { ...pkg(name, "npm"), source: `npm:${name}`, path: "", publisher: "ada", downloads: "1.2K/wk", published: "2026-01-02", link: "https://example.com/x", installed: name === "bravo" };
	}),
});

function setup(rows = [pkg("alpha", "npm"), pkg("bravo", "Git"), pkg("charlie", "Local")], updates?: Promise<{ index: number; latest: string }[]>, search = catalog) {
	const results: (PaletteRequest | undefined)[] = [];
	const searches: [string, number][] = [];
	let height = 24;
	const ui = new PackagePalette(rows, theme, {
		availableRows: () => height - 2, requestRender() {},
		search: (query, from, signal) => {
			searches.push([query, from]);
			return search(query, from, signal);
		},
	}, (r) => results.push(r), updates);
	ui.focused = true;
	return {
		results, searches,
		resize: (rows: number) => height = rows,
		text: (width = 80) => ui.render(width).map(stripVTControlCharacters).join("\n"),
		lines: (width: number) => ui.render(width),
		key: (...keys: string[]) => keys.forEach((key) => ui.handleInput(key)),
	};
}

const order = (text: string) => [...text.matchAll(/\] (\w+) /g)].map((match) => match[1]).reverse();

async function selftest() {
	let ui = setup();
	assert.match(ui.text(), /Packages/);
	assert.doesNotMatch(ui.text(), /update/i, "no update check, no update status");
	assert.match(ui.text(), /Manage \(3\)\s+Discover /);
	assert.match(ui.text(), /All\s+Local\s+Git\s+npm .*\?  1\/3/);
	assert.match(ui.text(), /› \[  npm\] alpha /);
	assert.match(ui.text(), /About alpha/);
	assert.doesNotMatch(ui.text(), /navigate|cancel/);

	ui.key(TAB);
	assert.match(ui.text(), /› \[Local\] charlie/);
	assert.doesNotMatch(ui.text(), /alpha|bravo/);
	ui.key(TAB, TAB, TAB);
	assert.match(ui.text(), /alpha[^]*\?  1\/3/);

	ui.key("?");
	const help = () => ui.text().split("\n").slice(2, -3).map((line) => line.slice(2, -1).trim().replace(/\s{2,}/g, " = "));
	assert.deepEqual(help(), [
		"1 / 2 = Switch tabs", "j/k = ↑/↓ = Move", "g / G = Top / bottom", "/ = Search", "Enter = Select",
		"Tab = Filter", "s = Sort", "u = Update all", "d = Details", "Esc = Close",
	]);
	ui.key("?", "2", "?");
	assert.deepEqual(help(), ["1 / 2 = Switch tabs", "j/k = ↑/↓ = Move", "g / G = Top / bottom", "/ = Search", "Enter = Select", "d = Details", "Esc = Close"]);
	ui.key("?", "1", "?");
	ui.key("?", "d");
	assert.match(ui.text(), /Details[^]*alpha[^]*Version\s+│\n│ 1\.0\.0 [^]*\/pkgs\/alpha/);
	assert.doesNotMatch(ui.text(), /Update|→/, "nothing to update, nothing offered");
	ui.key("u", "i");
	assert.match(ui.text(), /Details[^]*alpha/);
	assert.doesNotMatch(ui.text(), /to install/);
	assert.deepEqual(ui.results, [], "u only updates from details when an update exists, and i only installs from discover");
	ui.key(ESC, "/", ..."bravo", ESC);
	assert.match(ui.text(), /› \[  Git\] bravo [^]*\/ bravo[^]*\?  1\/1/);
	assert.doesNotMatch(ui.text(), /alpha|charlie/);
	ui.key(" ", "i");
	assert.match(ui.text(), /Packages/, "space and i do nothing");

	ui.key(ENTER);
	assert.match(ui.text(), /Package [^]*bravo[^]*│ Git:bravo [^]*› Uninstall/);
	assert.doesNotMatch(ui.text(), /Update/);
	ui.key("j", "k", ENTER);
	assert.match(ui.text(), /Uninstall [^]*bravo[^]*Enter\s+Uninstall[^]*Esc\s+Cancel/);
	ui.key(ESC);
	assert.deepEqual(ui.results, []);
	ui.key(ENTER, ENTER, ENTER);
	assert.deepEqual(ui.results, [{ action: "remove", index: 1 }]);

	ui = setup();
	ui.key("u");
	assert.match(ui.text(), /Packages/, "u does nothing until an update is found");
	ui.key(ENTER, ESC, ESC);
	assert.deepEqual(ui.results, [undefined], "Esc leaves the menu, then closes");

	ui = setup([]);
	assert.match(ui.text(), /No packages/);
	ui.key("u", ENTER, "d");
	assert.match(ui.text(), /Packages/);
	assert.deepEqual(ui.results, [], "nothing to update, open or inspect");

	ui = setup([pkg("alpha", "npm"), { ...pkg("bravo", "Git"), state: "off", enabled: "Extensions 0 of 1 · Skills 0 of 4", update: "2.0.0" },
		{ ...pkg("charlie", "Local"), enabled: "Extensions 1 of 2" }]);
	assert.match(ui.text(), /\] bravo  off  ↑ update/);
	assert.match(ui.text(), /\] charlie\s+│/);
	assert.match(ui.text(), /\] alpha\s+│/);
	assert.match(ui.text(32), /\] bravo  ↑ update/, "narrow rows drop the state before the update marker");
	ui.key("/", ..."off", ESC);
	assert.match(ui.text(), /› \[  Git\] bravo[^]*\?  1\/1/);
	ui.key("d");
	assert.match(ui.text(), /Enabled\s+│\n│ Extensions 0 of 1 · Skills 0 of 4 /);
	ui.key(ESC, ESC, "k", "k", "d");
	assert.match(ui.text(), /charlie[^]*Enabled\s+│\n│ Extensions 1 of 2 /);

	ui = setup([pkg("alpha", "npm"), { ...pkg("bravo", "npm"), state: "missing", path: "" }]);
	assert.match(ui.text(), /\] bravo  missing\s+│/);
	assert.match(ui.text(), /\] alpha\s+│/);
	ui.key("/", ..."missing", ESC, "d");
	assert.match(ui.text(), /Details[^]*bravo[^]*Installed at\s+│\n│ Not installed /);

	const unsorted = [pkg("mike", "npm"), pkg("zulu", "Git"), pkg("alpha", "npm")];
	let found = Promise.resolve([{ index: 1, latest: "commit 1a2b3c4" }]);
	ui = setup(unsorted, found);
	await found;
	assert.deepEqual(order(ui.text()), ["zulu", "mike", "alpha"]);
	ui.key("s");
	assert.deepEqual(order(ui.text()), ["alpha", "mike", "zulu"]);
	ui.key("s");
	assert.deepEqual(order(ui.text()), ["mike", "zulu", "alpha"]);
	ui.key("s");
	assert.deepEqual(order(ui.text()), ["zulu", "mike", "alpha"]);

	found = Promise.resolve([{ index: 1, latest: "2.0.0" }]);
	ui = setup(undefined, found);
	assert.match(ui.text(), /Manage \(3\)\s+Discover\s+Checking for updates…/);
	assert.doesNotMatch(ui.text(), /↑/);
	await found;
	assert.match(ui.text(), /Manage \(3\)\s+Discover\s+↑ 1 update available \[u\]/);
	assert.match(ui.text(), /alpha\s+│\n│ › \[  Git\] bravo  ↑ update/);
	assert.equal(ui.text().match(/↑ update\b/g)?.length, 1);
	ui.key("u");
	assert.match(ui.text(), /Update [^]*All packages[^]*3 configured · 1 with updates · Pi itself is not updated/);
	ui.key(ESC, ENTER);
	assert.match(ui.text(), /› Update  1\.0\.0 → 2\.0\.0\s+│\n│   Uninstall/);
	ui.key("j", "j", "k", "j");
	assert.match(ui.text(), /  Update  1\.0\.0 → 2\.0\.0\s+│\n│ › Uninstall/);
	ui.key(ESC, "d");
	assert.match(ui.text(), /Version\s+│\n│ 1\.0\.0 → 2\.0\.0 · u to update/);
	assert.doesNotMatch(ui.text(), /Available/);
	ui.key("u");
	assert.deepEqual(ui.results, [{ action: "update", index: 1 }]);
	ui.key(ESC, ENTER, ENTER, ESC, "u", "y");
	assert.deepEqual(ui.results.slice(1), [{ action: "update", index: 1 }, { action: "update" }]);

	found = Promise.resolve([{ index: 0, latest: "2.0.0" }, { index: 1, latest: "2.0.0" }]);
	ui = setup(undefined, found);
	ui.key("k", "k", "j", "j", ENTER);
	assert.match(ui.text(), /Package [^]*alpha[^]*› Uninstall/);
	await found;
	assert.match(ui.text(), /Package [^]*alpha[^]*  Update  1\.0\.0 → 2\.0\.0\s+│\n│ › Uninstall/);
	ui.key(ENTER);
	assert.match(ui.text(), /Uninstall [^]*alpha/);

	found = Promise.resolve([{ index: 0, latest: "2.0.0" }]);
	ui = setup(undefined, found);
	ui.key("k", "k");
	await found;
	assert.match(ui.text(), /› \[Local\] charlie[^]*\[  npm\] alpha  ↑ update/, "the cursor stays on its row");

	found = Promise.resolve([]);
	ui = setup(undefined, found);
	await found;
	assert.match(ui.text(), /No updates found/);
	const failed = Promise.reject(new Error("offline"));
	ui = setup(undefined, failed);
	await failed.catch(() => {});
	await null;
	assert.match(ui.text(), /Update check failed/);

	ui = setup();
	assert.equal(ui.searches.length, 0);
	ui.key("2");
	assert.match(ui.text(), /Manage \(3\)\s+Discover\s+Searching…[^]*Searching…/);
	await wait();
	assert.deepEqual(ui.searches, [["", 0]]);
	assert.match(ui.text(), /Discover \(120\)/);
	assert.match(ui.text(), /\[  npm\] bravo  ✓ installed  1\.2K\/wk\s+│\n│ › \[  npm\] pkg0  1\.2K\/wk/);
	assert.match(ui.text(), /╰─+ \?  1\/120 ╯/, "no footer switch, position against the whole catalog");
	assert.match(ui.text(), /About pkg0/);
	ui.key(TAB, "u", "s");
	assert.match(ui.text(), /› \[  npm\] pkg0 [^]*\?  1\/120/, "Manage-only keys do nothing here");
	ui.key("d");
	assert.match(ui.text(), /Details[^]*pkg0[^]*Publisher\s+│\n│ ada [^]*Weekly downloads\s+│\n│ 1\.2K [^]*Published\s+│\n│ 2026-01-02 [^]*npm:pkg0/);
	ui.key("j", "j", "j", "j", "j");
	assert.match(ui.text(), /Link\s+│\n│ https:\/\/example\.com\/x /);
	assert.doesNotMatch(ui.text(), /Installed at/);

	const colours = { fg: (token: string, text: string) => text && `<${token}>${text}</>`, bg: plain, bold: (text: string) => text, style: (text: string) => text } as unknown as Theme;
	const coloured = new PackagePalette([], colours, { availableRows: () => 22, requestRender() {}, search: catalog }, () => {});
	coloured.handleInput("2");
	await wait();
	const painted = coloured.render(80).join("\n");
	assert.match(painted, /<muted>\[  npm\]<\/> bravo<success>  ✓ installed<\/><dim>  1\.2K\/wk<\/>/);
	assert.match(painted, /<muted>\[  npm\]<\/> pkg0<dim>  1\.2K\/wk<\/>/);
	ui.key(ESC);
	assert.match(ui.text(38), /\] bravo  ✓ installed\s+│/);
	ui.key("k", "d");
	assert.match(ui.text(), /Details[^]*bravo[^]*Installed\s+│\n│ Yes /);
	assert.doesNotMatch(ui.text(), /to install/);
	ui.key("i");
	assert.match(ui.text(), /Details[^]*bravo/, "an installed package is not installed again");
	ui.key(ESC, "j", "d");
	assert.match(ui.text(), /Details[^]*pkg0[^]*Version\s+│\n│ 1\.0\.0 · i to install /);
	ui.key("i");
	assert.match(ui.text(), /Install [^]*pkg0[^]*Only install sources you trust/);

	ui.key(ESC, ENTER);
	assert.match(ui.text(), /Install [^]*pkg0[^]*1\.0\.0 · by ada · 1\.2K\/wk[^]*Only install sources you trust[^]*Enter\s+Install[^]*Esc\s+Cancel/);
	ui.key(ESC, "k", ENTER);
	assert.match(ui.text(), /› \[  npm\] bravo  ✓ installed/);
	assert.deepEqual(ui.results, []);
	ui.key("j", ENTER, ENTER);
	assert.deepEqual(ui.results, [{ action: "install", source: "npm:pkg0" }]);

	ui.key(ESC, "g");
	await wait();
	assert.deepEqual(ui.searches, [["", 0], ["", 50]]);
	assert.match(ui.text(), /› \[  npm\] pkg49 [^]*\?  50\/120/);
	ui.key("g");
	await wait();
	ui.key("g");
	await wait();
	assert.deepEqual(ui.searches.map(([, from]) => from), [0, 50, 100]);
	assert.match(ui.text(), /› \[  npm\] pkg119 [^]*\?  120\/120/);

	ui.key("/", ..."web", ENTER, ENTER, "d");
	assert.equal(ui.searches.length, 3);
	assert.match(ui.text(), /Packages[^]*Searching…/);
	assert.doesNotMatch(ui.text(), /pkg119/);
	await wait(300);
	assert.deepEqual(ui.searches.at(-1), ["web", 0]);
	assert.equal(ui.searches.length, 4, "one request for three keystrokes");
	assert.match(ui.text(), /Discover \(120\)[^]*› \[  npm\] found-web [^]*\/ web[^]*\?  1\/1 ╯/, "a search counts its own results");
	ui.key("1");
	assert.match(ui.text(), /› \[  npm\] alpha[^]*\/ Search[^]*All\s+Local/);
	ui.key("l");
	assert.match(ui.text(), /found-web[^]*\/ web/);
	assert.equal(ui.searches.length, 4, "coming back does not search again");
	ui.key(ESC);
	await wait();
	assert.deepEqual(ui.searches.at(-1), ["", 0]);
	assert.match(ui.text(), /Discover \(120\)/);

	let release = () => {};
	ui = setup(undefined, undefined, async (query, from, signal) => {
		if (!query) await new Promise<void>((resolve) => release = resolve);
		return catalog(query, from, signal);
	});
	ui.key("2", "/", "x");
	await wait(300);
	release();
	await wait();
	assert.match(ui.text(), /found-x/);
	assert.doesNotMatch(ui.text(), /pkg0/);

	let fail = true;
	ui = setup(undefined, undefined, async (...args) => {
		if (fail) throw new Error("npm search failed (503)");
		return catalog(...args);
	});
	ui.key("2");
	await wait();
	assert.match(ui.text(), /Discover\s+npm search failed \(503\)[^]*Search failed/);
	ui.key(ENTER, "d");
	assert.match(ui.text(), /Packages/, "nothing to install or inspect");
	fail = false;
	ui.key("1", "2");
	await wait();
	assert.match(ui.text(), /Discover \(120\)[^]*pkg0/);

	fail = true;
	ui.key("g");
	await wait();
	assert.match(ui.text(), /npm search failed \(503\)[^]*› \[  npm\] pkg49 /);
	const sent = ui.searches.length;
	ui.key("1", "2", "j", "k", "j", "k");
	await wait();
	assert.equal(ui.searches.length, sent, "a failed page load is not retried on every key press");
	fail = false;
	const now = Date.now;
	Date.now = () => now() + 10_000;
	ui.key("j", "k");
	Date.now = now;
	await wait();
	assert.equal(ui.searches.length, sent + 1, "it is retried once the pause is over");
	assert.match(ui.text(), /\?  50\/120 ╯/);
	assert.doesNotMatch(ui.text(), /npm search failed/);

	fail = true;
	ui.key("/", "x", ENTER);
	await wait(300);
	ui.key(ENTER, "d");
	assert.match(ui.text(), /Packages[^]*Search failed/);
	assert.doesNotMatch(ui.text(), /pkg49/);
	assert.deepEqual(ui.results, []);

	assert.equal(gitSource("git@github.com:a/b"), "git:git@github.com:a/b");
	for (const text of ["git:github.com/a/b", "https://github.com/a/b@v1", "ssh://git@github.com/a/b"]) assert.equal(gitSource(text), text);
	for (const text of ["web access", "https://github.com", "git:", "https://github.com/a b", "npm:foo", "./path/x"]) assert.equal(gitSource(text), undefined, text);
	ui = setup(undefined, undefined, async (query, from, signal) => {
		if (!query) return catalog(query, from, signal);
		const found = await searchCatalog(query, from, signal);
		return { ...found, rows: found.rows.map((row) => ({ ...row, installed: false })) };
	});
	ui.key("2");
	await wait();
	assert.match(ui.text(), /\/ Search, or paste a git URL to install it/);
	ui.key("/", ..."git@github.com:a/b", ESC);
	await wait(300);
	assert.match(ui.text(), /› \[  Git\] git@github\.com:a\/b\s+│[^]*not from the catalog[^]*\?  1\/1 ╯/);
	assert.doesNotMatch(ui.text(), /pkg0/);
	ui.key("d");
	assert.match(ui.text(), /Details[^]*Install\s+│\n│ i to install /);
	ui.key("i");
	assert.match(ui.text(), /Install [^]*git@github\.com:a\/b\s+│\n│ git:git@github\.com:a\/b [^]*Only install sources you trust/);
	ui.key(ENTER);
	assert.deepEqual(ui.results, [{ action: "install", source: "git:git@github.com:a/b" }]);

	const good = { package: { name: "@scope/good", version: "1.2.3", description: "Fine\x1b[31m\nprint", keywords: ["pi-package", "Subagent"], date: "2026-01-02T03:04:05Z", publisher: { username: "GitHub Actions" }, maintainers: [{ username: "Grace" }, null], links: { repository: "git+https://example.com/hopper/tools.git", npm: "https://npm.example/good" } }, downloads: { weekly: 783107 } };
	const body = { total: 9, objects: [good, { package: { name: "--registry=evil" } }, { package: { name: "Has Space" } }, { package: {} }, null] };
	const row = {
		name: "@scope/good", source: "npm:@scope/good", kind: "npm", path: "", description: "Fine print", version: "1.2.3",
		publisher: "GitHub Actions", downloads: "783.1K/wk", published: "2026-01-02", link: "https://example.com/hopper/tools.git",
	};
	assert.deepEqual(parseCatalog(body), { rows: [row], total: 9 });
	assert.deepEqual(parseCatalog("nonsense"), { rows: [] });
	assert.deepEqual(parseCatalog(body, 0, "zzz"), { rows: [] });
	assert.deepEqual(parseCatalog(body, 0, "zzz SUBAGENTS"), { rows: [row] });
	assert.deepEqual(parseCatalog(body, 0, "print"), { rows: [row] });
	for (const found of ["grace", "hopper", "hopper/tools"]) assert.deepEqual(parseCatalog(body, 0, found), { rows: [row] }, found);
	for (const hidden of ["example", "https", "git", "actions"]) assert.deepEqual(parseCatalog(body, 0, hidden), { rows: [] }, hidden);
	const page = { total: 500, objects: Array.from({ length: 250 }, () => good) };
	assert.equal(parseCatalog(page, 100).next, 350);
	assert.equal(parseCatalog(page, 100, "fine").next, 350);
	assert.equal(parseCatalog({ total: 500, objects: Array.from({ length: 249 }, () => good) }, 100).next, undefined);
	assert.equal(parseCatalog(page, 100, "zzz").next, undefined);

	assert.deepEqual([...installedNames([
		{ source: "npm:@scope/a@1.2.3", name: "@scope/a" }, { source: "npm:b", name: "" }, { source: "git:github.com/owner/fork", name: "c" },
		{ source: "../local", name: "d" }, { source: "git:github.com/owner/skills", name: "" },
	])].sort(), ["@scope/a", "b", "c", "d"]);

	assert.deepEqual(summary("Installing npm:x...\nadded 3 packages in 2s\nInstalled npm:x\n"), { text: "Installed npm:x", changed: true });
	assert.deepEqual(summary("Updating a...\nHEAD is now at 2c60614 Sync\nUpdated 2 packages:\n  npm:x 1.0.0 -> 1.1.0\n  git:h/o/r fb7a22c -> 2c60614\n"),
		{ text: "Updated 2 packages:\n  npm:x 1.0.0 -> 1.1.0\n  git:h/o/r fb7a22c -> 2c60614", changed: true });
	assert.deepEqual(summary("Updating a...\nPackages are already up to date\n"), { text: "Packages are already up to date", changed: false });
	assert.deepEqual(summary("npm:x is already up to date\n"), { text: "npm:x is already up to date", changed: false });
	assert.deepEqual(summary("Skipped package updates (offline mode)\n"), { text: "Skipped package updates (offline mode)", changed: false });
	assert.deepEqual(summary("npm:x is still 1.0.0 (registry reports 1.1.0)\nnpm:x was not updated, see the warnings above\n"),
		{ text: "npm:x is still 1.0.0 (registry reports 1.1.0)\nnpm:x was not updated, see the warnings above", changed: false });
	assert.deepEqual(summary("\x1b[32mRemoved npm:x\x1b[39m\n"), { text: "Removed npm:x", changed: true });
	assert.deepEqual(summary(""), { text: "", changed: true }, "an unrecognised result still reloads");

	for (const keys of [[], ["/", "a"], ["?"], ["d"], [ENTER, "j"], [ENTER, "j", ENTER], ["u"], ["2"], ["2", "k", "d"], ["2", "d"], ["2", "d", "i"], ["2", ENTER]]) {
		for (const height of [4, 7, 9, 13, 30]) {
			for (const width of [1, 5, 12, 30, 44, 100]) {
				found = Promise.resolve([{ index: 0, latest: "2.0.0" }, { index: 1, latest: "commit 1a2b3c4" }]);
				ui = setup(undefined, found);
				await found;
				ui.resize(height);
				for (const key of keys) {
					ui.key(key);
					if (key === "2") await wait(1);
				}
				const lines = ui.lines(width);
				assert.ok(lines.length <= Math.max(1, height - 2), `${keys} ${width}x${height}: ${lines.length} lines`);
				for (const line of lines) assert.ok(visibleWidth(line) <= width, `${keys} ${width}x${height}: ${line}`);
			}
		}
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (event, ctx) => {
		if (event.reason === "reload") ctx.ui.notify("reloaded");
	});
	pi.registerCommand("ppm-selftest", {
		description: "Check the ppm palette",
		async handler(_args, ctx) {
			try {
				await selftest();
				ctx.ui.notify("palette ok");
			} catch (error) {
				ctx.ui.notify(error instanceof Error ? error.stack ?? error.message : String(error), "error");
			}
		},
	});
}
