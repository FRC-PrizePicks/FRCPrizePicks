'use strict';
// Account validation rules, carried over from the old server.
// Usernames double as Firebase Auth emails via a synthetic, non-deliverable
// domain, so they must stay valid in both an RTDB key and an email local part.
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_DOMAIN = 'fpp.invalid'; // RFC 2606 reserved TLD — can never receive mail

exports.usernameOk = u => USERNAME_RE.test(String(u || ''));
exports.usernameError = 'Username: 3-20 letters, numbers or _';
exports.passwordOk = p => String(p || '').length >= 6;
exports.passwordError = 'Password must be at least 6 characters';
exports.emailFor = username => String(username).trim().toLowerCase() + '@' + EMAIL_DOMAIN;
