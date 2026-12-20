import { expect, it } from "vitest";
import { STREAM_REVEAL_DURATION_MS, StreamRevealTimeline } from "./StreamRevealTimeline";

it("extends an unfinished reveal smoothly without moving its frontier backwards", () => {
  expect(STREAM_REVEAL_DURATION_MS).toBe(120);
  const reveal = new StreamRevealTimeline("甲乙丙", true, 0);
  expect(reveal.position(60)).toBe(1.5);
  reveal.update("甲乙丙丁戊己", true, 60);
  expect(reveal.position(60)).toBe(1.5);
  expect(reveal.position(120)).toBe(3.75);
  reveal.update("甲乙丙丁戊己庚辛壬", true, 120);
  expect(reveal.position(120)).toBe(3.75);
  expect(reveal.position(180)).toBe(6.375);
  expect(reveal.position(239)).toBeLessThan(9);
  expect(reveal.position(240)).toBe(9);
});
it("preserves active velocity on small follow-up appends so old text never suffers Zeno lag", () => {
  const initial = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉";
  const reveal = new StreamRevealTimeline(initial, true, 0, 120);
  expect(reveal.position(40)).toBeCloseTo(10);
  // Rapid 1-character appends must never slow down the active 0.25 chars/ms frontier.
  reveal.update(`${initial}甲`, true, 40);
  expect(reveal.position(80)).toBeCloseTo(20);
  reveal.update(`${initial}甲乙`, true, 80);
  // Every character from the initial burst still finishes on schedule at t = 120 ms.
  expect(reveal.position(120)).toBeCloseTo(30);
  expect(reveal.position(128)).toBe(32);
});
it("finishes the last fade after streaming ends without restarting the clock", () => {
  const reveal = new StreamRevealTimeline("甲乙丙", true, 0);
  reveal.update("甲乙丙", false, 40);
  expect(reveal.position(60)).toBe(1.5);
  expect(reveal.position(120)).toBe(3);
});
it("shows history, corrections and reduced motion immediately", () => {
  const history = new StreamRevealTimeline("历史消息", false, 0);
  expect(history.position(0)).toBe(4);
  history.update("更新历史", false, 10);
  expect(history.position(10)).toBe(4);
  const stream = new StreamRevealTimeline("旧文字", true, 0);
  stream.update("新文字", true, 100);
  expect(stream.position(100)).toBe(3);
  stream.update("新文字继续", true, 150);
  stream.settle();
  expect(stream.position(150)).toBe(5);
});

it("changes the configured duration from its current frontier, and accepts zero", () => {
  const reveal = new StreamRevealTimeline("甲乙丙丁", true, 0, 1000);
  expect(reveal.position(200)).toBe(.8);
  reveal.update("甲乙丙丁", true, 200, 600);
  expect(reveal.position(200)).toBe(.8);
  expect(reveal.position(500)).toBeCloseTo(2.4);
  expect(reveal.position(800)).toBe(4);
  reveal.update("甲乙丙丁戊", true, 800, 0);
  expect(reveal.position(800)).toBe(5);
});
