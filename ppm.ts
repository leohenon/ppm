import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultPackageManager, getAgentDir, SettingsManager, type ExtensionAPI, type ResolvedPaths } from "@earendil-works/pi-coding-agent";
import { display, searchCatalog } from "./catalog.ts";
import { PackagePalette, type PackageRow, type PaletteRequest } from "./palette.ts";

const INSTALL = "+ Install package";
const UPDATE = "↑ Update all packages";

function localPath(source: string, settingsDir: string) {
	if (source.startsWith("file://")) return fileURLToPath(source);
	const home = process.env.HOME || homedir();
	if (source === "~") return home;
	if (source.startsWith("~/") || (process.platform === "win32" && source.startsWith("~\\"))) {
		return join(home, source.slice(2));
	}
	return resolve(settingsDir, source);
}

function resources(resolved: ResolvedPaths | undefined, source: string) {
	return (["extensions", "skills", "prompts", "themes"] as const).flatMap((type) => {
		const mine = resolved?.[type].filter(({ metadata }) => metadata.origin === "package" && metadata.source === source) ?? [];
		return mine.length ? [{ type, on: mine.filter((resource) => resource.enabled).length, total: mine.length }] : [];
	});
}

export function installedNames(packages: { source: string; name: string }[]) {
	return new Set(packages.flatMap(({ source, name }) => [name, ...(source.startsWith("npm:") ? source.slice(4).trim().match(/^@?[^@]+/) ?? [] : [])]).filter(Boolean));
}

export function summary(stdout: string) {
	const lines = stdout.split("\n").map(display).filter(Boolean);
	const closing = lines.at(-1) ?? "";
	const updated = lines.findLastIndex((line) => /^Updated \d+ packages?:$/.test(line));
	return {
		text: updated >= 0 ? [lines[updated], ...lines.slice(updated + 1).map((line) => `  ${line}`)].join("\n")
			: /warnings above$/.test(closing) ? lines.slice(-6).join("\n") : closing,
		changed: !/already up to date$|warnings above$|^Skipped package updates/.test(closing),
	};
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("ppm", {
		description: "Manage Pi packages",
		async handler(_args, ctx) {
			const { ui, cwd } = ctx;
			if (!ctx.hasUI) {
				ui.notify("Open /ppm in an interactive session.", "warning");
				return;
			}

			try {
				const agentDir = getAgentDir();
				const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
				const [problem] = settings.drainErrors();
				if (problem) throw new Error(`${problem.path ?? problem.scope}: ${problem.error.message}`);

				const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: settings });
				const configured = manager.listConfiguredPackages();
				const resolved = await manager.resolve(async () => "skip").catch(() => undefined);
				const packages = configured.map((pkg, i) => {
					const source = pkg.source.trim();
					const kind: PackageRow["kind"] = source.startsWith("npm:") ? "npm" : /^(git:|(?:https?|ssh):\/\/)/.test(source) ? "Git" : "Local";
					let manifest: { name?: unknown; description?: unknown; version?: unknown } = {};
					try {
						if (pkg.installedPath) manifest = JSON.parse(readFileSync(join(pkg.installedPath, "package.json"), "utf8")) ?? {};
					} catch {
					}
					const counts = resources(resolved, pkg.source);
					const on = counts.reduce((sum, count) => sum + count.on, 0);
					const total = counts.reduce((sum, count) => sum + count.total, 0);
					return {
						source, kind, path: pkg.installedPath, name: typeof manifest.name === "string" ? manifest.name : "",
						label: `${i + 1}. ${display(source)}`,
						row: {
							name: display(source.replace(/^(npm|git):/, "")), source: display(source), kind,
							description: display(manifest.description),
							version: display(manifest.version), path: display(pkg.installedPath),
							state: !pkg.installedPath ? "missing" : total && !on ? "off" : undefined,
							enabled: counts.map(({ type, on, total }) => `${type[0].toUpperCase()}${type.slice(1)} ${on} of ${total}`).join(" · "),
						} as PackageRow,
					};
				});

				const [npm = "npm", ...npmArgs] = settings.getNpmCommand() ?? [];
				const latest = async (pkg: typeof packages[number]) => {
					try {
						if (pkg.kind === "npm") {
							const { stdout } = await pi.exec(npm, [...npmArgs, "view", pkg.source.slice(4).trim(), "version", "--json"], { cwd, timeout: 10_000 });
							const version = display([JSON.parse(stdout)].flat().at(-1));
							if (version) return version;
						} else {
							const { stdout } = await pi.exec("git", ["ls-remote", "origin", "HEAD"], { cwd: pkg.path, timeout: 10_000 });
							const commit = /^[0-9a-f]{7}/.exec(stdout)?.[0];
							if (commit) return `commit ${commit}`;
						}
					} catch {
					}
					return "newer version";
				};

				const installed = installedNames(packages);

				let request: PaletteRequest | undefined;
				if (ctx.mode === "tui") {
					const updates = process.env.PI_OFFLINE ? undefined : manager.checkForAvailableUpdates().then((found) => Promise.all(found
						.map((update) => configured.findIndex((pkg) => pkg.source === update.source))
						.filter((index) => index >= 0)
						.map(async (index) => ({ index, latest: await latest(packages[index]) }))));
					request = await ui.custom<PaletteRequest | undefined>((tui, theme, _keybindings, done) => new PackagePalette(
						packages.map((pkg) => pkg.row), theme,
						{
							availableRows: () => tui.terminal.rows - 2,
							requestRender: () => tui.requestRender(),
							search: async (query, from, signal) => {
								if (process.env.PI_OFFLINE) throw new Error("Pi is in offline mode");
								const found = await searchCatalog(query, from, signal);
								return { ...found, rows: found.rows.map((row) => ({ ...row, installed: installed.has(row.name) })) };
							},
						},
						done, updates,
					));
				} else {
					const title = packages.length ? "Packages · select a package to remove" : "Packages · none configured";
					const choice = await ui.select(title, [INSTALL, ...(packages.length ? [UPDATE] : []), ...packages.map((pkg) => pkg.label)]);
					if (choice === INSTALL) {
						const source = (await ui.input("Package source", "npm:name, git:github.com/owner/repo, or ./path"))?.trim();
						if (!source) return;
						if (!(await ui.confirm("Install package?", `Install ${display(source)}? Only install sources you trust.`))) return;
						request = { action: "install", source };
					} else if (choice === UPDATE) {
						if (await ui.confirm("Update packages?", "Update all packages shown in the list?")) request = { action: "update" };
					} else {
						const index = packages.findIndex((pkg) => pkg.label === choice);
						if (index >= 0 && await ui.confirm("Remove package?", choice!)) request = { action: "remove", index };
					}
				}
				if (!request) return;

				let args: string[];
				let status: string;
				if (request.action === "install") {
					const { source } = request;
					if (source.startsWith("-") || /^npm:\s*-/.test(source) || /\p{Cc}/u.test(source)) {
						throw new Error("Enter a package source, not a command-line option.");
					}
					args = ["install", source];
					status = `Installing ${source.replace(/^(npm|git):/, "")}…`;
				} else if (request.action === "update" && request.index !== undefined) {
					const pkg = packages[request.index];
					args = ["update", "--extension", pkg.source];
					status = `Updating ${pkg.row.name}…`;
				} else if (request.action === "update") {
					const count = packages.filter((pkg) => pkg.row.update).length;
					args = ["update", "--extensions"];
					status = count ? `Updating ${count} package${count === 1 ? "" : "s"}…` : "Updating packages…";
				} else {
					const pkg = packages[request.index];
					args = ["remove", pkg.kind === "Local" ? localPath(pkg.source, agentDir) : pkg.source];
					status = `Uninstalling ${pkg.row.name}…`;
				}

				ui.setStatus("ppm", status);
				let done: ReturnType<typeof summary>;
				const prompt = process.env.GIT_TERMINAL_PROMPT;
				process.env.GIT_TERMINAL_PROMPT = "0";
				try {
					const result = await pi.exec("pi", [...args, "--no-approve"], { cwd });
					if (result.code !== 0) {
						throw new Error(display(result.stderr || result.stdout).slice(-500) || `pi exited with code ${result.code}`);
					}
					done = summary(result.stdout);
				} finally {
					if (prompt === undefined) delete process.env.GIT_TERMINAL_PROMPT;
					else process.env.GIT_TERMINAL_PROMPT = prompt;
					ui.setStatus("ppm", undefined);
				}
				let warn = /warnings above$/.test(done.text);
				if (request.action === "install") {
					await settings.reload();
					const { source } = request;
					const entry = manager.listConfiguredPackages().find((pkg) => !configured.some((old) => old.source === pkg.source))
						?? configured.find((pkg) => pkg.source === source);
					const loads = entry && await manager.resolve(async () => "skip").then((found) => resources(found, entry.source), () => undefined);
					if (loads?.length === 0) {
						done.text += ", but Pi found nothing to load in it";
						warn = true;
					}
				}
				if (done.changed) {
					if (!ctx.isIdle()) ui.setStatus("ppm", "Reloading once Pi is idle…");
					await ctx.waitForIdle();
					ui.setStatus("ppm", undefined);
					await ctx.reload();
				}
				if (done.text) ui.notify(done.text, warn ? "warning" : "info");
			} catch (error) {
				ui.notify(display(error instanceof Error ? error.message : String(error)), "error");
			}
		},
	});
}
