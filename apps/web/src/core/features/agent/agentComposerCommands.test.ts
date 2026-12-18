import { expect, it } from "vitest";
import { composerCommandQuery, parseGoalCommandArguments, readComposerCommand } from "./agentComposerCommands";

it.each(["/compact", " /compact  "])("recognizes the whole-input command %s", text => {
  expect(readComposerCommand(text)).toEqual({ name: "compact", arguments: "" });
});
it.each(["/goal", " /goal  "])("recognizes the /goal command %s", text => {
  expect(readComposerCommand(text)).toEqual({ name: "goal", arguments: "" });
});
it("preserves /goal objective arguments and query matching", () => {
  expect(readComposerCommand("/goal 整理整本教材的学习体系")).toEqual({ name: "goal", arguments: "整理整本教材的学习体系" });
  expect(composerCommandQuery("/go", 3)).toBe("go");
});
it.each(["@compact", "说明 /compact", "/Users/fixture/main.tex", "https://example.test/path", "/compact\n其他正文"])("keeps prose and paths ordinary: %s", text => {
  expect(readComposerCommand(text)).toBeNull();
  expect(composerCommandQuery(text, text.length)).toBeNull();
});
it("preserves arguments and distinguishes unknown commands for UI validation", () => {
  expect(readComposerCommand("/compact 参数")).toEqual({ name: "compact", arguments: "参数" });
  expect(readComposerCommand("/unknown")).toEqual({ name: "unknown", arguments: "" });
  expect(composerCommandQuery("/co", 3)).toBe("co");
  expect(composerCommandQuery("/compact", 0)).toBeNull();
});
it("parses /goal subcommands pause, resume, clear, toggle, and free-text objective", () => {
  expect(parseGoalCommandArguments("")).toEqual({ type: "toggle" });
  expect(parseGoalCommandArguments("   ")).toEqual({ type: "toggle" });
  expect(parseGoalCommandArguments("pause")).toEqual({ type: "pause" });
  expect(parseGoalCommandArguments(" PAUSE ")).toEqual({ type: "pause" });
  expect(parseGoalCommandArguments("resume")).toEqual({ type: "resume" });
  expect(parseGoalCommandArguments("Resume")).toEqual({ type: "resume" });
  expect(parseGoalCommandArguments("clear")).toEqual({ type: "clear" });
  expect(parseGoalCommandArguments("CLEAR")).toEqual({ type: "clear" });
  expect(parseGoalCommandArguments("整理完整知识体系")).toEqual({ type: "activate", objective: "整理完整知识体系" });
  expect(readComposerCommand("/goal pause")).toEqual({ name: "goal", arguments: "pause" });
  expect(readComposerCommand("/goal resume")).toEqual({ name: "goal", arguments: "resume" });
  expect(readComposerCommand("/goal clear")).toEqual({ name: "goal", arguments: "clear" });
});
