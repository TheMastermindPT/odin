// tests/helpers/board-views.mjs — hand-built boards for the tests of `odin board`'s HTML
// page: a worktree row, map steps and the three views, each with `extra` laid over it,
// and readers of the rendered page (its text, its sections, one step's entry).

export const FEATURES = ".odin/artifacts/features";

/** The time the pages are made at. */
export const NOW = new Date(2026, 10, 27, 14, 52).getTime();

/** An ISO time `minutes` before NOW. */
export const before = (minutes) =>
	new Date(NOW - minutes * 60_000).toISOString();

/** A readable, clean, idle worktree row. */
export const row = (name, extra = {}) => ({
	path: `/repo/${name.replaceAll("/", "-")}`,
	name,
	branch: name,
	head: "abc1234",
	feature: null,
	next: null,
	waiting_on: { who: "unknown", reason: "no open question or lead step" },
	behind_base: {
		status: "ok",
		ref: "main",
		behind: 0,
		changed: [],
		note: "local refs",
	},
	rebase: { status: "ready" },
	dirty: { changed: 0, untracked: 0 },
	state: "ok",
	commits: [],
	current_by: null,
	last_stage: null,
	...extra,
});

/** A row whose branch owns the feature folder `feature`. */
export const owner = (name, feature, extra = {}) =>
	row(name, { feature, current_by: "branch", ...extra });

/** What an open question looks like in a row. */
export const asked = (minutes) => ({
	who: "human",
	asked_at: before(minutes),
});

/** A next step `action` on `target`. */
export const next = (action, target) => ({
	action,
	reason: `${action} ${target}`,
	target,
});

/** The dependencies of a step, for its `extra`. */
export const needs = (...ids) => ({ depends_on: ids });

/** A map step. */
export const step = (id, title, status, extra = {}) => ({
	id,
	title,
	kind: "slice",
	status,
	depends_on: [],
	...extra,
});

const NO_FLEET = { overlaps: [], drift: [] };

/** What was read of the plans: every feature, every flat brief, what its proofs say of
    each built slice, what was unreadable. */
export const plans = (features = [], extra = {}) => ({
	features,
	briefs: [],
	gates: [],
	unread: [],
	...extra,
});

export const mapView = (items, extra = {}, read = plans()) => ({
	mode: "map",
	plans: read,
	board: {
		map: {
			effort: "kiln",
			title: "Kiln controller",
			updated: "2026-11-27T10:00:00Z",
		},
		items,
		worktrees: [row("main")],
		drift: [],
		snapshot: null,
		fleet: NO_FLEET,
		...extra,
	},
});

/** What the proofs say of the built slice `file`. */
export const gate = (file, state, reason = `${state} at abc1234`) => ({
	file,
	state,
	reason,
});

export const featuresView = (features, extra = {}, gates = []) => ({
	mode: "features",
	plans: plans("status" in features ? [] : features, { gates }),
	board: { features, worktrees: [row("main")], fleet: NO_FLEET, ...extra },
});

export const listView = (maps, extra = {}, read = plans()) => ({
	mode: "map-list",
	plans: read,
	board: { maps, worktrees: [row("main")], fleet: NO_FLEET, ...extra },
});

export const slice = (id, extra = {}) => ({
	id,
	file: `${FEATURES}/glaze/slices/${id}.md`,
	title: `Step ${id}`,
	status: "draft",
	approval: "matches",
	provenance: null,
	...extra,
});

export const feature = (slug, slices, extra = {}) => ({
	slug,
	path: `${FEATURES}/${slug}`,
	status: "in-progress",
	current: false,
	branch: null,
	last_changed: null,
	intent: {
		file: `${FEATURES}/${slug}/intent.md`,
		title: null,
		status: "in-progress",
		approval: "matches",
		provenance: null,
	},
	slices: slices.map((s) => ({
		...s,
		file: `${FEATURES}/${slug}/slices/${s.id}.md`,
	})),
	...extra,
});

// ---- reading the page ----------------------------------------------------------------

export const decode = (s) =>
	s
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");

/** The text of an HTML fragment: a block ends a word, spaces collapsed. */
export const textOf = (html) =>
	decode(
		html
			.replace(/<\/?(?:p|li|h\d|dt|dd|div|ul|dl)\b[^>]*>/g, " ")
			.replace(/<[^>]*>/g, ""),
	)
		.replace(/\s+/g, " ")
		.trim();

export const bodyOf = (html) => html.slice(html.indexOf("<body>"));

/** Everything above the folded part, as text. */
export const aboveFold = (html) => {
	const body = bodyOf(html);
	return textOf(body.slice(0, body.indexOf("<details")));
};

/** The folded part, as text. */
export const fold = (html) => textOf(html.slice(html.indexOf("<details")));

/** The HTML of the section titled `title`, or null when the page has none. */
export const sectionOf = (html, title) =>
	html
		.split("<section")
		.slice(1)
		.map((part) => `<section${part.split("</section>")[0]}`)
		.find((part) => new RegExp(`<h2>${title}( <small>|</h2>)`).test(part)) ??
	null;

/** The top-level entries of the section titled `title`, as text. */
export const entriesOf = (html, title) => {
	const part = sectionOf(html, title);
	return part === null
		? []
		: part
				.split(/^<li/m)
				.slice(1)
				.map((li) => textOf(`<li${li}`));
};

/** The titles of the page's sections, in order. */
export const titlesOf = (html) =>
	[...html.matchAll(/<h2>([^<]*?)(?: <small>|<\/h2>)/g)].map((m) => m[1]);
