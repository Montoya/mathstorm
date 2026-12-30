// Source-level ports from TMS32. Keep the table in the mapped image so
// the original two columns and strict comparisons survive unchanged.

// 0x40a7c7 .. 0x40a805. The thresholds are the LAST totals below a rank.
export function rankForTotal(view, total, column) {
  for (let rank = 8; rank > 1; rank--) {
    const threshold = view.getInt32(0x44e7e8 + rank * 8 + column * 4, true);
    if (total > threshold) return rank;
  }
  return 1;
}

// Scene 10 at 0x412bb3. Return to the original code that prepares each
// filename, then let the game play the corresponding movie and enter scene 11.
export function descentBranch(previous, collected) {
  if (collected === 0) return 0x412c3a; // PARANOPZ
  if (previous < 450 && previous + collected >= 450) return 0x412c0e; // CLOSING5
  return 0x412c24; // PARACHUT
}
