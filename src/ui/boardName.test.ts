import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveLanguage, t as tr } from "../i18n";
import { boardInQuestion, boardTitle, calledLine, capital } from "./boardName";

const store = { get: async () => null, set: async () => undefined };
const speak = (language: "en" | "nl") => saveLanguage(store, language);
beforeEach(() => speak("en"));
afterEach(() => speak("en"));

describe("what a board is called", () => {
  // Three boards, the first removed, the third put at table 1.
  it("is its table, not the order it was added in", () => {
    const moved = { table: 1, name: "Board 3" };
    expect(boardTitle(moved)).toBe("Table 1");
    expect(calledLine(moved)).toBe("Alnasl calls this board “Board 3”.");
    expect(boardInQuestion(moved)).toBe("the board at table 1");
    expect(boardTitle({ table: 2, name: "Bord 2" })).toBe("Table 2");
  });

  it("keeps a name that says something", () => {
    for (const name of ["Window", "Board 06310", "SN 06310", "Board 3 (spare)", "Simulator 1"]) {
      expect(boardTitle({ table: 1, name })).toBe(`Table 1 · ${name}`);
      expect(calledLine({ table: 1, name })).toBeNull();
    }
  });

  it("is its name while it has no table", () => {
    const loose = { table: null, name: "Board 3" };
    expect([boardTitle(loose), boardInQuestion(loose), calledLine(loose)]).toEqual(["Board 3", "Board 3", null]);
  });

  it("starts a question with a capital, in Dutch too", async () => {
    await speak("nl");
    const asked = tr("box.ask.delete.title", { name: boardInQuestion({ table: 1, name: "Bord 3" }) });
    expect(capital(asked)).toBe("Het bord op tafel 1 verwijderen?");
  });
});
