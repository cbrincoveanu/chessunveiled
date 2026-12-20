import { describe, expect, it } from "vitest";
import { shouldIgnoreKeyEvent } from "./keyboard";

function makeEvent(key: string, overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    ...overrides,
  } as KeyboardEvent;
}

describe("shouldIgnoreKeyEvent", () => {
  it("ignores modifier chords", () => {
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowLeft", { metaKey: true }))).toBe(true);
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowRight", { ctrlKey: true }))).toBe(true);
    expect(shouldIgnoreKeyEvent(makeEvent(" ", { altKey: true }))).toBe(true);
  });

  it("ignores typing inside inputs, textareas, selects, and editable elements", () => {
    expect(
      shouldIgnoreKeyEvent(makeEvent(" ", { target: { tagName: "INPUT" } as unknown as EventTarget }))
    ).toBe(true);
    expect(
      shouldIgnoreKeyEvent(
        makeEvent("ArrowLeft", { target: { tagName: "TEXTAREA" } as unknown as EventTarget })
      )
    ).toBe(true);
    expect(
      shouldIgnoreKeyEvent(
        makeEvent("ArrowRight", { target: { tagName: "SELECT" } as unknown as EventTarget })
      )
    ).toBe(true);
    expect(
      shouldIgnoreKeyEvent(
        makeEvent(" ", {
          target: { tagName: "DIV", isContentEditable: true } as unknown as EventTarget,
        })
      )
    ).toBe(true);
  });

  it("avoids hijacking Space/Enter on focused buttons while allowing arrows", () => {
    const button = { tagName: "BUTTON" } as unknown as EventTarget;
    expect(shouldIgnoreKeyEvent(makeEvent(" ", { target: button }))).toBe(true);
    expect(shouldIgnoreKeyEvent(makeEvent("Enter", { target: button }))).toBe(true);
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowLeft", { target: button }))).toBe(false);
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowRight", { target: button }))).toBe(false);
  });

  it("allows plain navigation keys without a DOM target", () => {
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowLeft"))).toBe(false);
    expect(shouldIgnoreKeyEvent(makeEvent("ArrowRight"))).toBe(false);
    expect(shouldIgnoreKeyEvent(makeEvent(" "))).toBe(false);
    expect(shouldIgnoreKeyEvent(makeEvent("Enter"))).toBe(false);
  });
});
