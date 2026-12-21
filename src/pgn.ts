// The game a hall board has so far, as PGN. The box sends the moves in
// standard notation already; this puts the tags around them. Shared between
// the direct hall box screen and OpenPairings' Live boards screen.

import type { LiveGame, LiveTable } from "./api";
import type { BoxBoardDetail } from "./box";

const tag = (name: string, value: string) => `[${name} "${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;

const RESULTS = ["1-0", "0-1", "1/2-1/2"];

interface PgnSource {
  round: number | null;
  board_no: number | null;
  white: string | null;
  black: string | null;
  result: string | null;
  start_fen: string | null;
  moves: string[];
}

function formatPgn(source: PgnSource, event: string | null): string {
  const result = source.result && RESULTS.includes(source.result) ? source.result : "*";
  const fen = source.start_fen;
  const standard = !fen || fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq");

  const tags = [
    tag("Event", event ?? "?"),
    tag("Site", "?"),
    tag("Date", "????.??.??"),
    tag("Round", source.round === null ? "?" : String(source.round)),
    ...(source.board_no === null ? [] : [tag("Board", String(source.board_no))]),
    tag("White", source.white ?? "?"),
    tag("Black", source.black ?? "?"),
    tag("Result", result),
    ...(standard ? [] : [tag("SetUp", "1"), tag("FEN", fen!)]),
  ];

  // A set-up position may start with Black to move, at any move number.
  const [, side = "w", , , , number = "1"] = standard ? [] : fen!.split(" ");
  let move = Number(number) || 1;
  let white = side !== "b";

  const words: string[] = [];
  source.moves.forEach((san, i) => {
    if (white) words.push(`${move}.`);
    else if (i === 0) words.push(`${move}...`);
    words.push(san);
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

export function gamePgn(game: BoxBoardDetail, event: string | null): string {
  return formatPgn(
    {
      round: game.round,
      board_no: game.board_no,
      white: game.white,
      black: game.black,
      result: game.official ?? game.result,
      start_fen: game.start_fen,
      moves: game.plies.map((p) => p.san),
    },
    event,
  );
}

export function liveGamePgn(
  table: Pick<LiveTable, "round" | "board_no" | "pairing" | "board_result">,
  game: Pick<LiveGame, "result" | "moves" | "start_fen">,
  event: string | null,
): string {
  return formatPgn(
    {
      round: table.pairing?.round ?? table.round,
      board_no: table.pairing?.board ?? table.board_no,
      white: table.pairing?.white ?? null,
      black: table.pairing?.black ?? null,
      result: table.pairing?.result ?? game.result ?? table.board_result,
      start_fen: game.start_fen,
      moves: game.moves,
    },
    event,
  );
}
