'use strict';
// Discord webhook notifications. Game code calls queueNotify() during a
// request; the dispatcher awaits flushNotifies() before sending the response
// so serverless instances don't freeze mid-flight. A failing or unset webhook
// never breaks a request.
const HOOK = process.env.DISCORD_WEBHOOK_URL || '';
const MENTION = process.env.DISCORD_MENTION || '';
const SITE = process.env.SITE_URL || '';

const queue = [];
exports.queueNotify = (text, eid) => { queue.push({ text, eid }); };
exports.pendingNotifies = () => queue.length;

exports.flushNotifies = async () => {
  if (!HOOK || !queue.length) { queue.length = 0; return; }
  const items = queue.splice(0, queue.length);
  for (const { text, eid } of items) {
    const content = (MENTION ? MENTION + ' ' : '') + text + (SITE && eid ? '\n' + SITE + '/#/event/' + eid : '');
    try {
      await fetch(HOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'FPP Fantasy', content: content.slice(0, 1990), allowed_mentions: { parse: ['users'].concat(MENTION ? ['everyone'] : []) } }),
        signal: AbortSignal.timeout(3000)
      });
    } catch (e) {
      console.warn('discord webhook failed:', e && e.message);
    }
  }
};
