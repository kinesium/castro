import { describe, expect, it } from "vitest";
import { parseSettings, settingsTemplate } from "./settings.ts";
import { withSetting } from "./settings-file.ts";

describe("writing one setting", () => {
	it("changes its line alone, wherever that is", () => {
		const text = '# mine\n[look]\nmotion = false # for ssh\ntheme = "plum"\n\n[runs]\nkeep-awake = false\n';
		expect(withSetting(text, "look", "theme", '"smoke"')).toBe(text.replace('"plum"', '"smoke"'));
		expect(withSetting(text, "runs", "hold-at-limit", "true")).toBe(
			text.replace("[runs]\n", "[runs]\nhold-at-limit = true\n"),
		);
		expect(withSetting("[runs]\nkeep-awake = true\n", "look", "theme", '"smoke"')).toBe(
			'[runs]\nkeep-awake = true\n\n[look]\ntheme = "smoke"\n',
		);
		expect(withSetting("", "look", "theme", '"smoke"')).toBe('[look]\ntheme = "smoke"\n');
	});

	it("stands below what the template says of it", () => {
		const text = withSetting(settingsTemplate(), "look", "theme", '"frost"');
		expect(text).toContain('# theme = "ember"\ntheme = "frost"\n');
		expect(parseSettings(text)).toMatchObject({ settings: { look: { theme: "frost" } }, problems: [] });
	});
});
