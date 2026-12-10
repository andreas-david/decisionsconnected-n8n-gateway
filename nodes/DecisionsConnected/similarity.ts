import type { Card } from '../shared/api';

// Words that say little about what a question is about (German and English)
const STOP = new Set(
	(
		'wie welche welcher welches welchen welchem wir uns unser unsere der die das den dem des ein eine einen einem einer und oder mit von auf für fuer im in an am zu zum zur bei nach vor ' +
		'ist sind wird werden soll sollen sollten wollen muss müssen kann können darf dürfen nehmen nutzen verwenden benutzen wählen entscheiden setzen legen machen geben ' +
		'wann warum wo was wer wozu damit dann nur auch noch schon später jetzt neu neue ' +
		'how which what who when why where we our the a an and or with of on for in at to by is are will should shall must can do does use choose take now new'
	).split(' '),
);

const norm = (t: string): string[] =>
	t
		.toLowerCase()
		.replace(/[^a-z0-9äöüß ]+/g, ' ')
		.split(/\s+/)
		.filter(Boolean);

const content = (t: string): Set<string> =>
	new Set(norm(t).filter((w) => !STOP.has(w) && w.length > 2));

const jaccard = (a: Set<string>, b: Set<string>): number => {
	if (!a.size || !b.size) return 0;
	let inter = 0;
	for (const x of a) if (b.has(x)) inter++;
	return inter / (a.size + b.size - inter);
};

/** Similarity of the written title (Dice coefficient over character pairs), 0 to 1. */
function spelling(a: string, b: string): number {
	if (a === b) return a ? 1 : 0;
	const pairs = (t: string): Map<string, number> => {
		const m = new Map<string, number>();
		for (let i = 0; i < t.length - 1; i++) {
			const p = t.slice(i, i + 2);
			m.set(p, (m.get(p) ?? 0) + 1);
		}
		return m;
	};
	const pa = pairs(a);
	const pb = pairs(b);
	let inter = 0;
	for (const [p, n] of pa) inter += Math.min(n, pb.get(p) ?? 0);
	const total = Math.max(a.length - 1, 0) + Math.max(b.length - 1, 0);
	return total ? (2 * inter) / total : 0;
}

/** How similar an existing decision is to a planned question (0 to 1): spelling of the title, shared content words and options. */
export function similarity(title: string, options: string[], c: Card): number {
	const t = spelling(norm(title).join(' '), norm(c.title).join(' '));
	const cw = jaccard(content(title), content(c.title));
	const mine = new Set(options.map((o) => norm(o).join(' ')));
	const theirs = new Set((c.options ?? []).map((o) => norm(o.title).join(' ')));
	const j = jaccard(mine, theirs);
	return Math.max(
		t,
		j ? 0.5 * t + 0.5 * j : 0,
		cw >= 0.6 ? cw : 0,
		cw >= 0.4 && j >= 0.3 ? 0.6 * cw + 0.4 * j : 0,
	);
}
