import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installSkill, refreshSkill, removeSkill, skillMarkdown, skillStatus } from "./skill";

function home(...agents: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "flint-skill-"));
  for (const a of agents) mkdirSync(join(dir, a), { recursive: true });
  return dir;
}
const skillFile = (h: string, dir: string) => join(h, dir, "flint", "SKILL.md");

describe("flint agent skill", () => {
  it("is a valid Agent Skill with Flint's marker and version", () => {
    const md = skillMarkdown("1.2.3");
    expect(md.startsWith("---\nname: flint\ndescription: ")).toBe(true);
    expect(md).toContain('flint-version: "1.2.3"');
    expect(md).toContain("flint agents");
  });

  it("installs exclusively to ~/.agents/skills/flint and cleans legacy Flint copies", () => {
    const h = home(".claude", ".cursor");
    // Simulate a legacy Flint-installed copy in ~/.claude/skills/flint.
    mkdirSync(join(h, ".claude/skills/flint"), { recursive: true });
    writeFileSync(skillFile(h, ".claude/skills"), skillMarkdown("0.1.0"));
    const status = installSkill(h, "0.1.1");
    expect(status.targets.filter((t) => t.installed).map((t) => t.id)).toEqual(["agents"]);
    expect(existsSync(skillFile(h, ".agents/skills"))).toBe(true);
    expect(existsSync(skillFile(h, ".claude/skills"))).toBe(false);
    expect(existsSync(join(h, ".cursor/skills"))).toBe(false);
    expect(skillStatus(h).installed).toBe(true);
  });

  it("leaves a different skill named flint alone, and won't follow a symlink", () => {
    const h = home();
    mkdirSync(join(h, ".agents/skills/flint"), { recursive: true });
    writeFileSync(skillFile(h, ".agents/skills"), "---\nname: flint\ndescription: rock collecting\n---\n");
    const status = installSkill(h, "0.1.1");
    const target = status.targets[0]!;
    expect(target.installed).toBe(false);
    expect(target.note).toMatch(/different skill/);
    expect(readFileSync(skillFile(h, ".agents/skills"), "utf8")).toContain("rock collecting");
    removeSkill(h);
    expect(readFileSync(skillFile(h, ".agents/skills"), "utf8")).toContain("rock collecting");

    const h2 = home();
    mkdirSync(join(h2, "elsewhere"));
    mkdirSync(join(h2, ".agents/skills"), { recursive: true });
    symlinkSync(join(h2, "elsewhere"), join(h2, ".agents/skills/flint"));
    const status2 = installSkill(h2, "0.1.1");
    expect(status2.targets[0]!.installed).toBe(false);
    expect(existsSync(join(h2, "elsewhere", "SKILL.md"))).toBe(false);
  });

  it("refreshes copies from an older Flint or updated skill text and removes only its own", () => {
    const h = home();
    installSkill(h, "0.1.0");
    expect(refreshSkill(h, "0.1.0")).toBe(0);
    // Editing the body while keeping the Flint marker should trigger refresh even on the same version.
    writeFileSync(skillFile(h, ".agents/skills"), readFileSync(skillFile(h, ".agents/skills"), "utf8") + "\n# stale\n");
    expect(refreshSkill(h, "0.1.0")).toBe(1);
    expect(refreshSkill(h, "0.2.0")).toBe(1);
    expect(readFileSync(skillFile(h, ".agents/skills"), "utf8")).toContain('flint-version: "0.2.0"');
    const after = removeSkill(h);
    expect(after.installed).toBe(false);
    expect(existsSync(join(h, ".agents/skills/flint"))).toBe(false);
  });
});
