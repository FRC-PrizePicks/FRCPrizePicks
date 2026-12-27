// Reacts to the player's ranked status (queued, matched, invited), which rides
// on /api/me and /api/ranked, so it works from any page.
import { S } from '../core/state.js';
import { toast } from '../ui/toast.js';

export const isQueued = () => !!(S.me && S.me.ranked && S.me.ranked.queued);

export function noteRanked(next) {
  const prev = (S.me && S.me.ranked) || {};
  if (!S.me || !next) return;
  S.me.ranked = next;
  if (next.invites > (prev.invites || 0)) toast('You have a ranked party invite');
  if (prev.queued && next.match) {
    const v = S.page.name === 'event' && S.page.v;
    // never pull a player out of an event match they are playing right now
    if (v && v.current && v.current.mine && v.type !== 'ranked') toast('Ranked match found. Open Ranked to join it');
    else { toast('Match found'); location.hash = '#/event/' + next.match; }
  }
}
