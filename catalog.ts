import { stripVTControlCharacters } from "node:util";
import type { PackageRow } from "./palette.ts";

const PAGE = 250;
const NPM_NAME = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/;
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function display(text: unknown) {
	return typeof text === "string" ? stripVTControlCharacters(text).replace(/\p{Cc}+/gu, " ").trim() : "";
}

export function parseCatalog(body: any, from = 0, query = ""): { total?: number; rows: PackageRow[]; next?: number } {
	const objects: any[] = Array.isArray(body?.objects) ? body.objects : [];
	const words = query.toLowerCase().split(/\s+/).filter(Boolean).map((word) => word.replace(/(?<=..)s$/, ""));
	const rows = objects.flatMap((object): PackageRow[] => {
		const pkg = object?.package;
		if (typeof pkg?.name !== "string" || !NPM_NAME.test(pkg.name)) return [];
		const maintainers = Array.isArray(pkg.maintainers) ? pkg.maintainers.map((maintainer: any) => display(maintainer?.username)).join(" ") : "";
		const repository = display(pkg.links?.repository).replace(/^[^:]+:\/\/[^/]+\//, "").replace(/\.git$/, "");
		const text = `${pkg.name} ${display(pkg.description)} ${Array.isArray(pkg.keywords) ? pkg.keywords.join(" ") : ""} ${maintainers} ${repository}`.toLowerCase();
		if (words.length && !words.some((word) => text.includes(word))) return [];
		const weekly = object.downloads?.weekly;
		return [{
			name: pkg.name, source: `npm:${pkg.name}`, kind: "npm", path: "",
			description: display(pkg.description), version: display(pkg.version),
			publisher: display(pkg.publisher?.username),
			downloads: typeof weekly === "number" ? `${compact.format(weekly)}/wk` : "",
			published: display(pkg.date).slice(0, 10),
			link: display(pkg.links?.repository ?? pkg.links?.npm).replace(/^git\+/, ""),
		}];
	});
	return {
		rows,
		...(!words.length && typeof body?.total === "number" ? { total: body.total } : {}),
		...(objects.length >= PAGE && (!words.length || rows.length) ? { next: from + objects.length } : {}),
	};
}

export function gitSource(text: string) {
	const source = text.startsWith("git@") ? `git:${text}` : text;
	return /^(git:|(https?|ssh):\/\/)[^\s/]+\/\S+$/.test(source) ? source : undefined;
}

export async function searchCatalog(query: string, from: number, signal: AbortSignal): Promise<ReturnType<typeof parseCatalog>> {
	const source = gitSource(query);
	if (source) {
		const description = "Install this repository. It is not from the catalog, and ppm has not checked that it is a Pi package.";
		return { rows: [{ name: source.replace(/^git:/, ""), source, kind: "Git", description, version: "", path: "" }] };
	}
	const text = encodeURIComponent(`keywords:pi-package ${query}`.trim());
	const response = await fetch(`https://registry.npmjs.org/-/v1/search?text=${text}&size=${PAGE}&from=${from}`, {
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (!response.ok) throw new Error(response.status === 429 ? "npm is limiting searches, try again shortly" : `npm search failed (${response.status})`);
	return parseCatalog(await response.json(), from, query);
}
