// Date formats, clock and age style (upstream v0.10.1 `stamp`, `ageWords`, `whenText`, the `dates`, `clock` and
// `ageStyle` options, `toggleTime` on `e` and the five-way column button, hooks/tree.ts:380-446, hooks/buttons.ts).
// Every time is built from local wall-clock fields (`new Date(y, m, d, h, min)`), so the expectations hold in any
// time zone; the DST cases pin a zone that changes its offset on that day.
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, setSetting, toOptions } from "../src/settings";
import { ageWords, stamp, type WhenStyle, whenText } from "../src/tree";
import { boot } from "./pane-harness";
import { makeWorld, mount, start, texts, type World } from "./world";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe("stamp", () => {
	const t = at(2026, 11, 4, 15, 40);
	test("writes the day year-month-day, day-month or month-day, then the time", () => {
		expect(stamp(t)).toBe("2026-11-04 15:40");
		expect(stamp(t, "day-month")).toBe("04-11 15:40");
		expect(stamp(t, "month-day")).toBe("11-04 15:40");
		expect(stamp(0, "day-month", "12h")).toBe("");
	});

	test("the 12h clock pads the hour with a space, and midnight and noon are 12", () => {
		expect(stamp(t, "year-month-day", "12h")).toBe("2026-11-04  3:40 PM");
		expect(stamp(at(2026, 1, 9, 0, 5), "month-day", "12h")).toBe("01-09 12:05 AM");
		expect(stamp(at(2026, 1, 9, 12, 0), "day-month", "12h")).toBe("09-01 12:00 PM");
		expect(stamp(at(2026, 1, 9, 11, 59), "day-month", "12h")).toBe("09-01 11:59 AM");
		expect(stamp(at(2026, 1, 9, 23, 7), "year-month-day", "24h")).toBe("2026-01-09 23:07");
	});
});

describe("ageWords", () => {
	const now = at(2026, 6, 15, 12, 0);
	const ago = (s: number) => now - s * 1000;
	test("just now, minutes and hours ago, singular for one", () => {
		expect(ageWords(0, now)).toBe("");
		expect(ageWords(ago(59), now)).toBe("just now");
		expect(ageWords(now + 30_000, now)).toBe("just now");
		expect(ageWords(ago(60), now)).toBe("1 minute ago");
		expect(ageWords(ago(12 * 60), now)).toBe("12 minutes ago");
		expect(ageWords(ago(3600), now)).toBe("1 hour ago");
		expect(ageWords(ago(5 * 3600 + 59 * 60), now)).toBe("5 hours ago");
	});

	test("from 6 hours on: hours the same day, then yesterday, days, weeks, months, and the exact time from 90 days", () => {
		expect(ageWords(at(2026, 6, 15, 0, 30), now)).toBe("11 hours ago");
		expect(ageWords(at(2026, 6, 14, 23, 0), now)).toBe("yesterday");
		expect(ageWords(at(2026, 6, 13, 12, 0), now)).toBe("2 days ago");
		expect(ageWords(at(2026, 6, 8, 12, 0), now)).toBe("1 week ago");
		expect(ageWords(at(2026, 5, 17, 12, 0), now)).toBe("4 weeks ago");
		expect(ageWords(at(2026, 5, 16, 12, 0), now)).toBe("1 month ago");
		expect(ageWords(at(2026, 3, 18, 12, 0), now)).toBe("2 months ago");
		expect(ageWords(at(2026, 3, 17, 12, 0), now)).toBe("2026-03-17 12:00");
		expect(ageWords(at(2026, 3, 17, 12, 0), now, () => "exact")).toBe("exact");
	});

	test("a time more than a minute ahead shows the exact time", () => {
		expect(ageWords(now + 120_000, now, () => "exact")).toBe("exact");
	});

	/** Runs `fn` with the process time zone set to `zone` (Bun applies a changed `TZ` at once), then restores it. */
	const inZone = (zone: string, fn: () => void) => {
		// Deleting TZ does not bring the machine zone back in Bun: restore it by name.
		const was = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
		process.env.TZ = zone;
		try {
			fn();
		} finally {
			process.env.TZ = was;
		}
	};

	for (const [zone, sat, mon] of [
		["America/New_York", [2026, 3, 7], [2026, 3, 9]],
		["Europe/Berlin", [2026, 3, 28], [2026, 3, 30]],
	] as const)
		test(`days count calendar days across the night the clocks go forward in ${zone}`, () => {
			inZone(zone, () => {
				const from = at(sat[0], sat[1], sat[2], 23, 30);
				const to = at(mon[0], mon[1], mon[2], 0, 15);
				// The zone really changed its offset that weekend: under 24 hours passed over two calendar days.
				expect(new Date(from).getTimezoneOffset()).not.toBe(new Date(to).getTimezoneOffset());
				expect(to - from).toBe(23.75 * 3_600_000);
				expect(ageWords(from, to)).toBe("2 days ago");
				expect(ageWords(at(sat[0], sat[1], sat[2], 9, 0), at(sat[0], sat[1], sat[2] + 1, 8, 0))).toBe("yesterday");
			});
		});

	test("days count calendar days across the night the clocks go back in Europe/Berlin", () => {
		inZone("Europe/Berlin", () => {
			const from = at(2026, 10, 24, 23, 30);
			const to = at(2026, 10, 25, 23, 0);
			expect(to - from).toBe(24.5 * 3_600_000);
			expect(ageWords(from, to)).toBe("yesterday");
			expect(ageWords(at(2026, 10, 20, 12, 0), at(2026, 10, 27, 12, 0))).toBe("1 week ago");
		});
	});
});

test("whenText: the exact time in the date format and clock, or the age in its style", () => {
	const now = at(2026, 6, 15, 12, 0);
	const t = at(2026, 6, 15, 11, 48);
	const old = at(2025, 12, 1, 18, 5);
	const style = (s: Partial<WhenStyle>): WhenStyle => ({
		age: false,
		ageStyle: "short",
		dates: "year-month-day",
		clock: "24h",
		...s,
	});
	expect(whenText(t, now, style({}))).toBe("2026-06-15 11:48");
	expect(whenText(t, now, style({ dates: "day-month", clock: "12h" }))).toBe("15-06 11:48 AM");
	expect(whenText(t, now, style({ age: true }))).toBe("12m");
	expect(whenText(t, now, style({ age: true, ageStyle: "words" }))).toBe("12 minutes ago");
	expect(whenText(old, now, style({ age: true, ageStyle: "words", dates: "month-day", clock: "12h" }))).toBe(
		"12-01  6:05 PM",
	);
	expect(whenText(0, now, style({ age: true }))).toBe("");
});

describe("settings", () => {
	test("dates, clock and ageStyle default to upstream's and fall back field by field", () => {
		expect(DEFAULT_SETTINGS).toMatchObject({ dates: "year-month-day", clock: "24h", ageStyle: "short" });
		expect(normalizeSettings({ dates: "month-day", clock: "13h", ageStyle: "words", column: "age" })).toEqual({
			...DEFAULT_SETTINGS,
			dates: "month-day",
			ageStyle: "words",
			column: "age",
		});
		expect(toOptions({ ...DEFAULT_SETTINGS, clock: "12h" }, false)).toMatchObject({ clock: "12h" });
	});

	test("/filetree-config validates them", () => {
		const r = setSetting(DEFAULT_SETTINGS, "dates", "day-month");
		expect(r.ok && r.settings.dates).toBe("day-month");
		const bad = setSetting(DEFAULT_SETTINGS, "clock", "12");
		expect(bad.ok ? "" : bad.error).toBe("clock must be one of: 24h | 12h.");
	});

	test("a settings file from before these keys (with column age) still loads", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ft-dates-"));
		try {
			const file = path.join(dir, "sidebar-extension.json");
			await fs.writeFile(file, JSON.stringify({ column: "age", glyphs: "nerd", size: 0.3 }));
			expect(await loadSettings(file)).toEqual({ ...DEFAULT_SETTINGS, column: "age", glyphs: "nerd", size: 0.3 });
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe("the pane", () => {
	const root = "/home/k/proj";
	const now = at(2026, 6, 15, 12, 0);
	const world = (): World => ({
		os: "linux",
		env: { HOME: "/home/k" },
		cwd: root,
		top: "",
		dirs: {
			[root]: [
				["docs", "dir"],
				["fresh.ts", "file"],
				["old.md", "file"],
			],
			[`${root}/docs`]: [["guide.md", "file"]],
		},
		mtimes: {
			[`${root}/fresh.ts`]: at(2026, 6, 15, 11, 48),
			[`${root}/old.md`]: at(2026, 6, 14, 21, 30),
			[`${root}/docs/guide.md`]: at(2026, 6, 13, 9, 15),
		},
		status: "",
		numstat: "",
	});
	const shown = async (options: Parameters<typeof makeWorld>[1]) => {
		const w = makeWorld(world(), options);
		w.clock.t = now;
		await start(w);
		const ui = mount(w);
		await w.clock.settle();
		return { w, ui };
	};

	test("the date column follows dates and clock, folders included", async () => {
		const { ui } = await shown({ column: "date", dates: "day-month", clock: "12h" });
		const text = texts(ui);
		expect(text).toContain("15-06 11:48 AM");
		expect(text).toContain("14-06  9:30 PM");
		expect(text).toContain("13-06  9:15 AM");
	});

	test("the age column in words", async () => {
		const { ui } = await shown({ column: "age", ageStyle: "words" });
		const text = texts(ui);
		expect(text).toContain("12 minutes ago");
		expect(text).toContain("yesterday");
		expect(text).toContain("2 days ago");
	});

	test("e flips between age and exact time, and from sizes goes to the age; each choice is saved", async () => {
		const { w, ui } = await shown({ column: "age" });
		expect(texts(ui)).toContain(" 12m");
		await ui.post({ key: "e" });
		expect(texts(ui)).toContain("2026-06-15 11:48");
		await ui.post({ key: "e" });
		expect(texts(ui)).toContain(" 12m");
		await ui.press({ key: "size" });
		expect(texts(ui)).toContain(" 1 B");
		expect(ui.tree().headerRow?.metric?.label).toBe("Size");
		await ui.post({ key: "e" });
		expect(texts(ui)).toContain(" 12m");
		expect(ui.tree().headerRow?.metric?.label).toBe("Modified");
		expect(w.host.savedColumns).toEqual(["date", "age", "size", "age"]);
	});

	test("the age column redraws every minute, the date column does not", async () => {
		const { w, ui } = await shown({ column: "age" });
		await w.clock.advance(3 * 60_000);
		expect(texts(ui)).toContain(" 15m");
		await ui.post({ key: "e" });
		const before = w.host.invalidations;
		await w.clock.advance(5 * 60_000);
		expect(w.host.invalidations).toBe(before);
	});

	test("a new root keeps the column the user stopped on", async () => {
		const { w, ui } = await shown({ column: "age" });
		await ui.press({ key: "size" });
		await w.ctl.command("docs", 200);
		await w.clock.settle();
		expect(ui.tree().headerRow?.metric?.label).toBe("Size");
	});

	test("the pane tells omp which column to keep", async () => {
		const w = world();
		const b = await boot(w, { options: { column: "date" } });
		await b.app.ctl?.pressHeader("size");
		await b.clock.settle();
		expect(b.transport.of("column")).toEqual([{ t: "column", column: "age" }]);
	});
});
