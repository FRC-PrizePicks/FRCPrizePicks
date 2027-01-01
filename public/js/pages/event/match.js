// The live match panel: phase, monumental timer, strategy draft, climb button, alliances and the final score.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { fr, rk, tokens, traitChip } from '../../core/format.js';
import { PHASE, STRATS } from '../../data/constants.js';
import { icon } from '../../ui/icons.js';
import { toast } from '../../ui/toast.js';
import { needsUnlock, unlock, play } from '../../audio/synth.js';
import { aLabel, cap, redraw } from './helpers.js';

function allyCol(v, side, c) {
  const list = c[side];
  const label = c.alliances ? ' · ' + esc(aLabel(v, c.alliances[side === 'red' ? 0 : 1])) : '';
  return `<div class="ally ${side}"><h4><span class="side">${cap(side)} alliance${label}</span>${c.mine === side ? '<span class="yours">Your alliance</span>' : ''}</h4>
    ${list.map(t => `<div class="tm ${t.uid === S.me.id ? 'me' : ''}"><div class="row"><a href="#/player/${esc(t.username)}"><b>${esc(t.username)}</b></a>${fr(t.username)}${c.elos ? `<span class="meta small">${c.elos[t.uid]}</span>` : ''}<i class="dot ${t.active ? 'on' : ''}" title="${t.active ? 'Online' : 'Away'}"></i><span class="sp"></span>${t.robot ? `<a href="#/robot/${t.robot.id}">#${t.robot.number}</a> ${rk(t.robot.rank)}` : ''}</div>
      ${t.robot ? `<div class="small mute">EPA ${t.robot.epa} · DP ${t.robot.dp} · cap ${t.robot.capacity}</div><div>${(t.robot.traits || []).map(traitChip).join('')}</div>` : ''}
      ${c.myStrategies && c.mine === side ? `<div class="small">Strategy: <b>${c.myStrategies[t.uid] ? STRATS[c.myStrategies[t.uid]][0] : '<span class="mute">not chosen (random)</span>'}</b></div>` : ''}</div>`).join('')}</div>`;
}

export function resultBlock(c) {
  const r = c.result; if (!r) return '';
  const col = side => {
    const x = r[side], rp = r.rp[side], b = rp.bonus;
    return `<div class="ally ${side} center"><div class="scorebig ${side}">${x.score}</div>${r.winner === side ? '<div class="win">Winner</div>' : r.winner === 'tie' ? (r.tiebreak === side ? '<div class="win">Tie · wins on a random draw</div>' : '<div class="mute">Tie</div>') : ''}
      <table class="small scorecalc mt"><tr><td>Total EPA</td><td class="num">${x.epa}</td></tr><tr><td>Opponent DP</td><td class="num">−${x.oppDP}</td></tr><tr><td>Your DP reductions</td><td class="num">+${x.reduction}</td></tr><tr><td>Net DP applied</td><td class="num">−${x.netDP}</td></tr><tr><td>Climb points</td><td class="num">+${x.climb}</td></tr><tr><td>Human player points</td><td class="num">+${x.human}</td></tr></table>
      ${r.ranked ? '' : `<div class="mt"><span class="chip gold">+${rp.rp} RP</span>${b.energized ? '<span class="chip ok">Energized</span>' : ''}${b.supercharged ? '<span class="chip ok">Supercharged</span>' : ''}${b.traversal ? '<span class="chip ok">Traversal</span>' : ''}</div>`}</div>`;
  };
  return `<div class="alliances mt">${col('red')}${col('blue')}</div>`;
}

// What a ranked match did to your rating.
function eloLine(c) {
  const r = c.result && c.result.ranked && c.result.ranked[S.me.id]; if (!r) return '';
  return `<div class="center mt"><span class="chip ${r.delta > 0 ? 'ok' : ''}">${r.delta > 0 ? '+' : ''}${r.delta} Elo</span><span class="chip">Now ${r.elo}</span>${r.coins ? `<span class="chip gold">+${tokens(r.coins)}</span>` : ''}</div>`;
}

export function matchPanel(v) {
  const c = v.current; if (!c) return '';
  const ph = c.phase, me = S.me.id, over = ph === 'done' || ph === 'over', running = !over;
  let ctl = '';
  if (c.mine && ph === 'queue') {
    const side = c[c.mine].filter(t => t.uid === me || !t.active);
    ctl = `<div class="sub"><h3>Choose your strategy</h3>${side.map(t => `<div class="mt">${t.uid !== me ? `<div class="small mute">${esc(t.username)} is away. You can pick for them:</div>` : ''}<div class="strats">${(c.allowedBy[t.uid] || []).map(s => `<button class="strat ${c.myStrategies[t.uid] === s ? 'on' : ''}" data-act="strat" data-uid="${t.uid}" data-s="${s}">${STRATS[s][0]}<small>${STRATS[s][1]}</small></button>`).join('')}</div></div>`).join('')}
      <div class="small mute mt">Strategy locks when the queue timer ends. No pick means random.</div></div>`;
  }
  if (c.mine && c.canClimb && (ph === 'auto' || ph === 'endgame')) {
    const done = ph === 'auto' ? c.climbed.a : c.climbed.e;
    ctl += done
      ? `<button class="climb done mt" disabled>${icon('check')}Climb locked in</button>`
      : `<button class="climb mt" data-act="climb" data-open="${c.end - 2000}" disabled>Climb</button><div class="small mute center mt">Turns orange in the last 2 seconds</div>`;
  } else if (c.mine && c.canClimb && ph === 'teleop') {
    ctl += `<div class="small mute center mt">Auto climb ${c.climbed.a ? 'banked' : 'missed'} · endgame climb button appears next</div>`;
  }
  const soundHint = v.mine && running && needsUnlock()
    ? '<button class="ghost sm" data-act="sound-unlock">Enable match sounds</button>' : '';
  const who = c.mine ? `<span class="chip mine-${c.mine}">You're ${c.mine}</span>` : '<span class="chip">Spectating</span>';
  return `<div class="card"><div class="match-head"><h2>${esc(c.label)}</h2><span class="sp"></span>${soundHint}${who}</div>
    <div class="phase">${PHASE[ph] || ph}</div>${running ? `<div class="timer cd" data-end="${c.end}">…</div><div class="pending">Score pending</div>` : ''}${ctl}
    <div class="alliances mt">${allyCol(v, 'red', c)}${allyCol(v, 'blue', c)}</div>${over ? eloLine(c) + resultBlock(c) : ''}</div>`;
}

on('strat', async el => { await api(`/api/events/${S.page.id}/strategy`, 'POST', { strategy: el.dataset.s, uid: el.dataset.uid }); await S.page.poll(); });
on('climb', async el => { el.dataset.locked = 1; await api(`/api/events/${S.page.id}/climb`, 'POST', {}); toast('Climb locked in'); await S.page.poll(); });
on('sound-unlock', () => { unlock(); setTimeout(() => { play('blip'); redraw(); }, 60); });
