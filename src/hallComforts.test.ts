// The PGN of a box's game, which alarms are worth a buzz, and that a screen
// already in trouble when it opens does not buzz about it.

import { describe, expect, it } from "vitest";
import { alarmKeys, newAlarms } from "./alarmBuzz";
import type { BoxBoardDetail } from "./box";
import { gamePgn } from "./pgn";

function game(extra: Partial<BoxBoardDetail> = {}): BoxBoardDetail {
  return {
    round: 2, board_no: 4, white: 'Anna "A" Peeters', black: "Bart Claes", result: "1-0", official: null,
    start_fen: null, plies: ["e4", "e5", "Nf3"].map((san) => ({ san, flags: [] })), ...extra,
  } as BoxBoardDetail;
}

describe("gamePgn", () => {
  it("tags the game and numbers the moves", () => {
    const pgn = gamePgn(game(), "Open");
    expect(pgn).toContain('[Event "Open"]');
    expect(pgn).toContain('[White "Anna \\"A\\" Peeters"]');
    expect(pgn).toContain('[Board "4"]');
    expect(pgn).toContain("\n\n1. e4 e5 2. Nf3 1-0\n");
    expect(pgn).not.toContain("[FEN");
  });

  it("starts a set-up position where it starts", () => {
    const fen = "4k3/8/8/8/8/8/8/4K2R b K - 0 30";
    const pgn = gamePgn(game({ start_fen: fen, result: null, plies: [{ san: "Kd7", flags: [] }, { san: "O-O", flags: [] }] }), null);
    expect(pgn).toContain(`[FEN "${fen}"]`);
    expect(pgn).toContain("30... Kd7 31. O-O *");
  });

  it("keeps its lines short", () => {
    const long = game({ plies: Array.from({ length: 120 }, () => ({ san: "Nf3", flags: [] })) });
    for (const line of gamePgn(long, "Open").split("\n")) expect(line.length).toBeLessThanOrEqual(79);
  });
});

describe("alarms worth a buzz", () => {
  it("leaves set-up and unseen pieces alone", () => {
    expect(alarmKeys([{ key: "3", alarms: ["setup", "illegal_move", "pieces_unseen"] }])).toEqual(["3:illegal_move"]);
  });

  it("is only about what was not there before", () => {
    expect(newAlarms(new Set(["3:clock"]), ["3:clock", "4:clock"])).toEqual(["4:clock"]);
    expect(newAlarms(new Set(["3:clock"]), [])).toEqual([]);
  });
});
