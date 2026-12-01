import type { Theme } from "@earendil-works/pi-coding-agent";
import { Input, fuzzyFilter, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi,
	type Component, type Focusable } from "@earendil-works/pi-tui";

const TABS = ["Manage", "Discover"] as const;
type Tab = typeof TABS[number];
const FILTERS = ["All", "Local", "Git", "npm"] as const;
type SourceFilter = typeof FILTERS[number];

export interface PackageRow {
	name: string;
	source: string;
	kind: Exclude<SourceFilter, "All">;
	description: string;
	version: string;
	path: string;
	update?: string;
	state?: "off" | "missing";
	enabled?: string;
	installed?: boolean;
	publisher?: string;
	downloads?: string;
	published?: string;
	link?: string;
}

export type PaletteRequest = { action: "install"; source: string } | { action: "update"; index?: number } | { action: "remove"; index: number };
export type CatalogSearch = (query: string, from: number, signal: AbortSignal) => Promise<{ total?: number; rows: PackageRow[]; next?: number }>;
type KeyRows = readonly (readonly [string, string])[];

const KEY_HELP: KeyRows = [
	["1 / 2", "Switch tabs"],
	["j/k  ↑/↓", "Move"],
	["g / G", "Top / bottom"],
	["/", "Search"],
	["Enter", "Select"],
	["Tab", "Filter"],
	["s", "Sort"],
	["u", "Update all"],
	["d", "Details"],
	["Esc", "Close"],
];
const MANAGE_KEYS = ["Tab", "s", "u"];

export class PackagePalette implements Component, Focusable {
	private readonly views: Record<Tab, { search: Input; placeholder: string; rows: PackageRow[]; selected: number; start: number }>;
	private tab: Tab = "Manage";
	private sourceFilter: SourceFilter = "All";
	private mode: "list" | "search" | "help" | "details" | "actions" | "confirm" = "list";
	private sort: "updates" | "name" | undefined = "updates";
	private target: PackageRow | undefined;
	private action: PaletteRequest["action"] = "remove";
	private pending: PaletteRequest | undefined;
	private panelScroll = 0;
	private hasFocus = false;
	private updateCheck: "checking" | "done" | "failed" | undefined;
	private total: number | undefined;
	private next: number | undefined;
	private loaded = false;
	private searching = false;
	private searchError = "";
	private request: AbortController | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private retryAt = 0;

	constructor(
		private readonly rows: PackageRow[],
		private readonly theme: Theme,
		private readonly host: { availableRows(): number; requestRender(): void; search: CatalogSearch },
		private readonly done: (request?: PaletteRequest) => void,
		updates?: Promise<{ index: number; latest: string }[]>,
	) {
		const view = (placeholder: string) => ({
			search: new Input({ prompt: "/ ", placeholder, placeholderStyle: (s) => theme.fg("dim", s) }),
			placeholder, rows: [] as PackageRow[], selected: 0, start: 0,
		});
		this.views = { Manage: view("Search"), Discover: view("Search, or paste a git URL to install it") };
		this.filter();
		if (!updates) return;
		this.updateCheck = "checking";
		updates.then((found) => {
			for (const { index, latest } of found) this.rows[index].update = latest;
			this.updateCheck = "done";
			const manage = this.views.Manage;
			const current = manage.selected ? manage.rows[manage.selected] : undefined;
			this.filter();
			if (current) manage.selected = Math.max(0, manage.rows.indexOf(current));
		}, () => {
			this.updateCheck = "failed";
		}).then(() => this.host.requestRender());
	}

	get focused() { return this.hasFocus; }
	set focused(value: boolean) {
		this.hasFocus = value;
		this.syncFocus();
	}

	private get view() { return this.views[this.tab]; }

	private syncFocus() {
		for (const tab of TABS) this.views[tab].search.focused = this.hasFocus && this.mode === "search" && tab === this.tab;
	}

	private filter(reset = false) {
		const view = this.views.Manage;
		const query = view.search.getValue();
		const rows = this.rows.filter((row) => this.sourceFilter === "All" || row.kind === this.sourceFilter);
		view.rows = fuzzyFilter(rows, query, (row) => `${row.name} ${row.description} ${row.source} ${row.state ?? ""}`);
		if (!query.trim() && this.sort) {
			view.rows.sort(this.sort === "name" ? (a, b) => a.name.localeCompare(b.name)
				: (a, b) => Number(!!b.update) - Number(!!a.update));
		}
		if (reset) view.selected = view.start = 0;
		view.selected = Math.max(0, Math.min(view.selected, view.rows.length - 1));
	}

	private lookup(delay = 0, more = false) {
		clearTimeout(this.timer);
		this.request?.abort();
		const request = this.request = new AbortController();
		const view = this.views.Discover;
		if (!more) {
			view.rows = [];
			view.selected = view.start = 0;
			this.next = undefined;
			this.loaded = false;
		}
		this.searching = true;
		this.searchError = "";
		this.timer = setTimeout(async () => {
			try {
				const found = await this.host.search(view.search.getValue().trim(), more ? this.next ?? 0 : 0, request.signal);
				if (request !== this.request) return;
				view.rows = more ? [...view.rows, ...found.rows] : found.rows;
				this.total = found.total ?? this.total;
				this.next = found.next;
				this.loaded = true;
				this.retryAt = 0;
			} catch (error) {
				if (request !== this.request) return;
				this.searchError = error instanceof Error ? error.message : String(error);
				this.retryAt = Date.now() + 10_000;
			}
			this.searching = false;
			this.host.requestRender();
		}, delay);
	}

	invalidate() {
		for (const tab of TABS) this.views[tab].search.invalidate();
	}

	dispose() {
		clearTimeout(this.timer);
		this.request?.abort();
	}

	private actions(item: PackageRow): { label: string; request: PaletteRequest }[] {
		const index = this.rows.indexOf(item);
		return [
			...(item.update ? [{ label: "Update", request: { action: "update" as const, index } }] : []),
			{ label: "Uninstall", request: { action: "remove" as const, index } },
		];
	}

	handleInput(data: string) {
		const key = (...keys: Parameters<typeof matchesKey>[1][]) => keys.some((k) => matchesKey(data, k));
		const helpKey = key("?", "shift+/");
		const view = this.view;
		const item = view.rows[view.selected];
		const manage = this.tab === "Manage";
		if (key("ctrl+c", "ctrl+s")) return this.done();

		if (this.mode === "confirm") {
			if (key("return", "y")) return this.done(this.pending);
			if (!key("escape", "n")) return;
			this.mode = "list";
		} else if (this.mode === "actions" && this.target) {
			const actions = this.actions(this.target);
			const current = actions.findIndex(({ request }) => request.action === this.action);
			if (key("escape")) this.mode = "list";
			else if (key("down", "j", "up", "k")) {
				const next = current + (key("down", "j") ? 1 : -1);
				this.action = actions[Math.max(0, Math.min(actions.length - 1, next))].request.action;
			} else if (key("return")) {
				const { request } = actions[current];
				if (request.action !== "remove") return this.done(request);
				this.pending = request;
				this.mode = "confirm";
			} else return;
		} else if (this.mode === "help" || this.mode === "details") {
			if (this.mode === "details" && key("u") && this.target?.update) {
				return this.done({ action: "update", index: this.rows.indexOf(this.target) });
			}
			if (this.mode === "details" && key("i") && this.target?.installed === false) {
				this.pending = { action: "install", source: this.target.source };
				this.mode = "confirm";
			} else if (key("escape") || (this.mode === "help" ? helpKey : key("d", "return"))) this.mode = "list";
			else if (key("down", "j")) this.panelScroll++;
			else if (key("up", "k")) this.panelScroll = Math.max(0, this.panelScroll - 1);
			else return;
		} else if (key("tab")) {
			if (!manage) return;
			this.sourceFilter = FILTERS[(FILTERS.indexOf(this.sourceFilter) + 1) % FILTERS.length];
			this.filter(true);
		} else if (this.mode === "search") {
			if (key("escape", "return")) this.mode = "list";
			else {
				const before = view.search.getValue();
				view.search.handleInput(data);
				const value = view.search.getValue();
				if (/\p{Cc}/u.test(value)) view.search.setValue(value.replace(/\p{Cc}+/gu, " "));
				if (view.search.getValue() !== before) manage ? this.filter(true) : this.lookup(250);
			}
		} else if (key("escape")) {
			if (!view.search.getValue()) return this.done();
			view.search.setValue("");
			manage ? this.filter(true) : this.lookup();
		} else if (helpKey) {
			this.mode = "help";
			this.panelScroll = 0;
		} else if (key("1", "2", "h", "l", "left", "right")) {
			this.tab = key("1") ? "Manage" : key("2") ? "Discover" : manage ? "Discover" : "Manage";
			if (this.tab === "Discover" && !this.loaded && !this.searching) this.lookup();
		} else if (item && key("d")) {
			this.mode = "details";
			this.target = item;
			this.panelScroll = 0;
		} else if (item && key("return")) {
			this.target = item;
			if (manage) {
				this.mode = "actions";
				this.action = this.actions(item)[0].request.action;
			} else if (!item.installed) {
				this.pending = { action: "install", source: item.source };
				this.mode = "confirm";
			} else return;
		} else if (manage && key("u") && this.rows.some((row) => row.update)) {
			this.pending = { action: "update" };
			this.mode = "confirm";
		} else if (manage && key("s")) {
			this.sort = this.sort === "updates" ? "name" : this.sort === "name" ? undefined : "updates";
			this.filter(true);
		} else if (key("down", "j")) {
			view.selected = Math.max(0, view.selected - 1);
		} else if (key("up", "k")) {
			view.selected = Math.min(Math.max(0, view.rows.length - 1), view.selected + 1);
		} else if (key("g", "shift+g")) {
			view.selected = key("g") ? Math.max(0, view.rows.length - 1) : 0;
		} else if (key("/")) {
			this.mode = "search";
		} else return;

		if (!manage && this.mode === "list" && !this.searching && this.next !== undefined && view.selected >= view.rows.length - 10 && Date.now() >= this.retryAt) {
			this.lookup(0, true);
		}

		this.syncFocus();
		this.invalidate();
		this.host.requestRender();
	}

	private renderTabs(width: number) {
		const th = this.theme;
		const counts = { Manage: this.rows.length, Discover: this.total };
		const bar = (showCounts: boolean, padding: number) => TABS.map((tab) => {
			const active = tab === this.tab;
			const label = th.style(tab, { fg: active ? "accent" : "muted", bold: active });
			const count = showCounts && counts[tab] !== undefined ? th.fg(active ? "muted" : "dim", ` (${counts[tab]})`) : "";
			const cell = " ".repeat(padding) + label + count + " ".repeat(padding);
			return active ? th.bg("selectedBg", cell) : cell;
		}).join(" ");
		let tabs = bar(true, 2);
		if (visibleWidth(tabs) > width) tabs = bar(false, 1);
		return visibleWidth(tabs) <= width ? tabs : th.bg("selectedBg", th.style(` ‹ ${this.tab} › `, { fg: "accent", bold: true }));
	}

	private renderFilters(width: number) {
		const th = this.theme;
		const option = (name: SourceFilter) => {
			const on = name === this.sourceFilter;
			const label = th.style(name, { fg: on ? "accent" : "muted", bold: on });
			return on ? th.bg("selectedBg", ` ${label} `) : ` ${label} `;
		};
		const all = FILTERS.map(option).join(" ");
		return ` ${visibleWidth(all) + 2 <= width ? all : option(this.sourceFilter)} `;
	}

	render(width: number): string[] {
		if (width < 4) return [truncateToWidth("ppm", Math.max(0, width), "")];
		const th = this.theme;
		const inner = width - 2;
		const contentWidth = width - 4;
		const available = Math.max(1, this.host.availableRows());
		const border = (s: string) => th.fg("borderMuted", s);
		const row = (s = "", selected = false) => {
			const content = ` ${truncateToWidth(s, contentWidth, "…", true)} `;
			return border("│") + (selected ? th.bg("selectedBg", content) : content) + border("│");
		};
		const cap = (top: boolean, left = "", right = "") => {
			const rightLabel = visibleWidth(left) + visibleWidth(right) + 2 <= inner ? right : "";
			const leftLabel = truncateToWidth(left, Math.max(0, inner - visibleWidth(rightLabel)), "");
			return border(top ? "╭" : "╰") + leftLabel +
				border("─".repeat(Math.max(0, inner - visibleWidth(leftLabel) - visibleWidth(rightLabel)))) +
				rightLabel + border(top ? "╮" : "╯");
		};
		const manage = this.tab === "Manage";
		const view = this.view;
		const item = view.rows[view.selected];
		const target = this.target;
		const removing = this.pending?.action === "remove" ? this.rows[this.pending.index] : undefined;
		const verb = this.pending?.action === "install" ? "Install" : removing ? "Uninstall" : "Update";
		const title = { list: "Packages", search: "Packages", help: "Keys", details: "Details", actions: "Package", confirm: verb }[this.mode];
		const top = cap(true, th.fg("text", ` ${title} `));
		if (available < 6) return [top, row("Resize terminal"), cap(false), ""].slice(0, available);

		const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(1, contentWidth));
		const updates = this.rows.filter((entry) => entry.update).length;
		if (this.mode !== "list" && this.mode !== "search") {
			const keys = (rows: KeyRows) => rows.flatMap(([key, action]) => contentWidth >= 44
				? wrap(th.fg("accent", key.padEnd(14)) + th.fg("muted", action))
				: [...wrap(th.fg("accent", key)), ...wrap(th.fg("muted", `  ${action}`)), ""]);
			const field = (label: string, value: string) => value ? [th.fg("dim", label), ...wrap(value).map((s) => th.fg("muted", s)), ""] : [];
			const heading = (name: string, note: string) => ["", ...wrap(name).map((s) => th.bold(s)), ...(note && note !== name ? wrap(note).map((s) => th.fg("muted", s)) : []), ""];
			const latest = (entry: PackageRow) => th.fg("muted", entry.version || "installed") + th.fg("warning", ` → ${entry.update}`);
			let body: string[] = [];
			let highlight = -1;
			if (this.mode === "help") {
				body = ["", ...keys(manage ? KEY_HELP : KEY_HELP.filter(([key]) => !MANAGE_KEYS.includes(key))), ""];
			} else if (this.mode === "confirm" && target && verb === "Install") {
				body = [
					...heading(target.name, [target.version, target.publisher && `by ${target.publisher}`, target.downloads].filter(Boolean).join(" · ") || target.source),
					...wrap(th.fg("muted", "Packages run code. Only install sources you trust.")), "",
					...keys([["Enter", verb], ["Esc", "Cancel"]]), "",
				];
			} else if (this.mode === "confirm") {
				body = [
					...(removing ? heading(removing.name, removing.source)
						: heading("All packages", `${this.rows.length} configured${updates ? ` · ${updates} with updates` : ""} · Pi itself is not updated`)),
					...keys([["Enter", verb], ["Esc", "Cancel"]]), "",
				];
			} else if (target && this.mode === "actions") {
				body = heading(target.name, target.source);
				const actions = this.actions(target);
				highlight = body.length + actions.findIndex(({ request }) => request.action === this.action);
				body.push(...actions.map(({ label, request }) => {
					const active = request.action === this.action;
					const note = request.action === "update" && target.update ? `  ${latest(target)}` : "";
					return (active ? th.fg("accent", "› ") : "  ") + th.style(label, { fg: "text", bold: active }) + note;
				}), "");
			} else if (target) {
				body = [
					...wrap(target.name).map((s) => th.bold(s)), "",
					...field("Description", target.description || "—"),
					...(target.update
						? [th.fg("dim", "Version"), ...wrap(`${latest(target)}${th.fg("dim", " · ")}${th.fg("accent", "u")}${th.fg("muted", " to update")}`), ""]
						: target.installed === false
						? [th.fg("dim", target.version ? "Version" : "Install"), ...wrap(`${th.fg("muted", target.version)}${th.fg("dim", target.version ? " · " : "")}${th.fg("accent", "i")}${th.fg("muted", " to install")}`), ""]
						: field("Version", target.version)),
					...field("Enabled", target.enabled ?? ""), ...field("Installed", target.installed ? "Yes" : ""),
					...field("Publisher", target.publisher ?? ""),
					...field("Weekly downloads", target.downloads?.replace("/wk", "") ?? ""), ...field("Published", target.published ?? ""),
					...field("Source", target.source), ...field("Link", target.link ?? ""),
					...field("Installed at", target.installed === undefined ? target.path || "Not installed" : ""),
				];
			}
			const pageSize = available - 3;
			if (highlight >= 0) this.panelScroll = highlight - pageSize + 1;
			this.panelScroll = Math.max(0, Math.min(this.panelScroll, body.length - pageSize));
			const end = Math.min(body.length, this.panelScroll + pageSize);
			const position = body.length > pageSize ? `${this.panelScroll + 1}–${end}/${body.length}` : "";
			const hint = this.mode === "details" ? ` ?${position ? `  ${position}` : ""} ` : position ? ` ${position} ` : "";
			return [top, ...body.slice(this.panelScroll, end).map((s, i) => row(s, this.panelScroll + i === highlight)), cap(false, "", th.fg("dim", hint)), ""];
		}

		const showSearch = available >= 8;
		const showSpacer = available >= 16;
		const showFooterGap = available >= 10;
		const descriptionRows = available >= 16 ? 2 : available >= 12 ? 1 : 0;
		const padDescription = descriptionRows > 0 && available >= 16;
		const descriptionHeight = descriptionRows + Number(descriptionRows > 0) + (padDescription ? 2 : 0);
		const overhead = 4 + (showSearch ? 2 : 0) + Number(showSpacer) + Number(showFooterGap) + descriptionHeight;
		const pageSize = Math.max(1, Math.min(14, available - overhead));
		view.start = Math.max(0, Math.min(view.start, view.rows.length - pageSize));
		if (view.selected < view.start) view.start = view.selected;
		if (view.selected >= view.start + pageSize) view.start = view.selected - pageSize + 1;

		const status = !manage ? this.searching ? th.fg("dim", "Searching…") : th.fg("error", this.searchError)
			: this.updateCheck === "checking" ? th.fg("dim", "Checking for updates…")
			: this.updateCheck === "failed" ? th.fg("dim", "Update check failed")
			: updates ? th.fg("warning", `↑ ${updates} update${updates === 1 ? "" : "s"} available`) + th.fg("accent", " [u]")
			: this.updateCheck ? th.fg("dim", "No updates found") : "";
		const lines = [top, row(`${this.renderTabs(contentWidth)}  ${status}`)];
		if (showSpacer) lines.push(row());

		for (let offset = 0; offset < pageSize; offset++) {
			const index = view.start + pageSize - 1 - offset;
			const entry = view.rows[index];
			if (!entry) {
				const empty = !manage && this.searching ? "Searching…" : !manage && this.searchError ? "Search failed"
					: view.search.getValue() ? "No matches"
					: this.sourceFilter === "All" || !manage ? "No packages" : `No ${this.sourceFilter} packages`;
				lines.push(row(!view.rows.length && offset === Math.floor(pageSize / 2) ? th.fg("muted", empty) : ""));
				continue;
			}
			const active = index === view.selected;
			const leading = `${active ? th.fg("accent", "› ") : "  "}${th.fg(entry.update ? "warning" : "muted", `[${entry.kind.padStart(5)}]`)} `;
			const nameWidth = Math.max(0, contentWidth - visibleWidth(leading));
			let room = nameWidth - Math.min(8, visibleWidth(entry.name));
			const take = (text: string | false | undefined) => {
				if (!text || visibleWidth(text) + 2 > room) return "";
				room -= visibleWidth(text) + 2;
				return `  ${text}`;
			};
			const mark = take(entry.update && "↑ update");
			const have = take(entry.installed && "✓ installed");
			const hint = th.fg(entry.state === "missing" ? "error" : "dim", take(entry.state)) + th.fg("success", have) + th.fg("dim", take(entry.downloads)) + th.fg("warning", mark);
			const name = truncateToWidth(entry.name, Math.max(0, nameWidth - visibleWidth(hint)), "…");
			lines.push(row(leading + th.style(name, { fg: entry.state ? "muted" : "text", bold: active }) + hint, active));
		}

		if (showSearch) {
			const query = view.search.getValue();
			lines.push(row(), row(this.mode === "search" && contentWidth >= 3 ? view.search.render(contentWidth)[0]
				: th.fg("muted", "/ ") + th.fg(query ? "text" : "dim", query || view.placeholder)));
		}
		if (showFooterGap) lines.push(row());

		if (descriptionRows) {
			lines.push(row(border("─".repeat(contentWidth))));
			if (padDescription) lines.push(row());
			const wrapped = item ? wrap(item.description || item.path || item.source) : [];
			const description = wrapped.slice(0, descriptionRows);
			if (wrapped.length > descriptionRows) {
				description[descriptionRows - 1] = truncateToWidth(description[descriptionRows - 1], Math.max(0, contentWidth - 1), "") + "…";
			}
			for (let i = 0; i < descriptionRows; i++) lines.push(row(th.fg("muted", description[i] || "")));
			if (padDescription) lines.push(row());
		}

		const count = manage ? view.rows.length : !view.search.getValue().trim() && this.total ? this.total
			: `${view.rows.length}${this.next === undefined ? "" : "+"}`;
		const position = view.rows.length ? `  ${view.selected + 1}/${count}` : "";
		lines.push(cap(false, manage ? this.renderFilters(inner) : "", th.fg("dim", ` ?${position} `)), "");
		return lines;
	}
}
