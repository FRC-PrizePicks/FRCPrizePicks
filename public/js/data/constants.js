// Display tables. Rules text mirrors the server; keep them in step with server.js.
export const TRAITS = {
  trench_dumper: ['Trench Dumper', 'No change.'],
  trench_turret: ['Trench Turret', 'Subtracts 20 DP from the opponent.'],
  bump_dumper: ['Bump Dumper', 'Gives the opponent max capacity × 1.10 as DP.'],
  bump_turret: ['Bump Turret', 'Gives the opponent max capacity × 0.75 as DP.'],
  hopperless: ['Hopperless', 'Gives the opponent 70 DP.'],
  shooterless: ['Shooterless', '0 EPA.'],
  fast: ['Fast', 'Subtracts 20 DP from the opponent; a Defense Bot that is Fast also adds 50 DP to its alliance.'],
  defense_bot: ['Defense Bot', 'Adds DP to its alliance: 40 per Trench Dumper, 15 per Trench Turret, 30 per Hopperless, capacity × 1.10 per Bump Dumper, capacity × 0.75 per Bump Turret.'],
  shotblocker: ['Shotblocker', 'Facing a Trench Dumper it takes 30% of that robot\'s EPA as DP (70% and stacking if it is also a Defense Bot).'],
  circular: ['Circular', 'Bump-only turret (4946 Alpha Dogs): bump multiplier drops from 0.75 to 0.5.'],
  slow: ['Slow', 'Gives no DP and has no defensive presence.'],
  l1_climb: ['L1 Climb', '15 pts in auto, 10 pts in endgame.'],
  l2_climb: ['L2 Climb', '15 pts in auto, 20 pts in endgame.'],
  l3_climb: ['L3 Climb', '15 pts in auto, 30 pts in endgame.']
};

export const STRATS = {
  scorer: ['Main Scorer', '+9% EPA, but your DP effects drop to 0'],
  defense: ['Main Defensive Bot', 'Defense Bot robots only — normal defensive conditions'],
  blended: ['Blended', 'No EPA boost, +20 DP (unless Slow)']
};

export const STATUS = {
  scheduled: 'Open for sign-up', quals: 'Qualifications', wait: 'Alliance selection soon',
  selection: 'Alliance selection', playoffs: 'Playoffs', complete: 'Complete', cancelled: 'Cancelled'
};

export const TYPES = {
  district: 'District Event', dcmp: 'District Championship', conference: 'Conference', cmpfinals: 'Championship Finals', ranked: 'Ranked match'
};

export const PHASE = {
  queue: 'Queue — choose a strategy', auto: 'Autonomous', teleop: 'Teleop', endgame: 'Endgame', done: 'Final score', over: 'Final score'
};

// Double-elimination bracket: match number to its pairing label.
export const BR = {
  1: 'A1 v A8', 2: 'A4 v A5', 3: 'A2 v A7', 4: 'A3 v A6', 5: 'L1 v L2', 6: 'L3 v L4', 7: 'W1 v W2',
  8: 'W3 v W4', 9: 'L7 v W6', 10: 'L8 v W5', 11: 'W7 v W8', 12: 'W9 v W10', 13: 'L11 v W12'
};

// Statuses during which an event is running.
export const LIVE_STATUSES = ['quals', 'selection', 'playoffs'];
