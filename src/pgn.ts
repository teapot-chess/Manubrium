// The game a hall board has so far, as PGN. The box sends the moves in
// standard notation already; this puts the tags around them.

import type { BoxBoardDetail } from "./box";

const tag = (name: string, value: string) => `[${name} "${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;

const RESULTS = ["1-0", "0-1", "1/2-1/2"];

export function gamePgn(game: BoxBoardDetail, event: string | null): string {
  const given = game.official ?? game.result;
  const result = given && RESULTS.includes(given) ? given : "*";
  const fen = game.start_fen;
  const standard = !fen || fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq");

  const tags = [
    tag("Event", event ?? "?"),
    tag("Site", "?"),
    tag("Date", "????.??.??"),
    tag("Round", game.round === null ? "?" : String(game.round)),
    ...(game.board_no === null ? [] : [tag("Board", String(game.board_no))]),
    tag("White", game.white ?? "?"),
    tag("Black", game.black ?? "?"),
    tag("Result", result),
    ...(standard ? [] : [tag("SetUp", "1"), tag("FEN", fen!)]),
  ];

  // A set-up position may start with Black to move, at any move number.
  const [, side = "w", , , , number = "1"] = standard ? [] : fen!.split(" ");
  let move = Number(number) || 1;
  let white = side !== "b";

  const words: string[] = [];
  game.plies.forEach((p, i) => {
    if (white) words.push(`${move}.`);
    else if (i === 0) words.push(`${move}...`);
    words.push(p.san);
    if (!white) move += 1;
    white = !white;
  });
  words.push(result);

  const lines: string[] = [""];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last && last.length + word.length + 1 > 79) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }

  return `${tags.join("\n")}\n\n${lines.join("\n")}\n`;
}
