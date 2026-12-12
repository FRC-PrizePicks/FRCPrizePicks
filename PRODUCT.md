# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
FRC (FIRST Robotics Competition) students and fans in a shared community. They already know the teams, robots and jargon (EPA, DP, alliance selection, district points). They play against each other alongside real district events, on phones and laptops about equally, and get event, match and strategy pings through Discord.

## Product Purpose
FPP Fantasy is a fantasy esports game built on FRC robots. Players earn tokens, buy robots from a shop (priced by tier), sign up for scheduled district and championship events, choose a strategy before each live 3v3 match, take part in alliance selection and playoffs, and climb district-point standings. Success is players returning for every event window and following the matches live.

## Positioning
Fantasy sports for robots: the assets are real FRC teams' robots with traits (Trench Dumper, Bump Turret, Defense Bot, climb levels), and the matches are a live game with hidden scores, timed phases (queue, auto, teleop, endgame) and bracket playoffs. A generic fantasy-sports skin could not carry the robot traits, the match clock or the alliance-selection ritual.

## Operating Context
- Runs locally by default (Node server plus local SQLite); can be hosted for shared multiplayer.
- The first account created becomes the moderator; moderators manage robots, events, divisions, tokens and test accounts.
- Matches run on a game clock: 1:00 queue (pick a strategy), 0:20 auto, 1:30 teleop, 0:30 endgame. Scores stay hidden until the match ends; climb buttons unlock in the last 2 seconds of auto and endgame.
- Route map (hash router): shop, login/signup, home (events and district standings), robot page, player profiles and players list, districts, championship, rules, event page (sign-up, live match, alliance selection, playoffs), moderator tools.

## Capabilities and Constraints
- The client is a single page with no build step, served by `server.js` (Node `http`), with a JSON API under `/api/*`.
- Rank tiers and prices, traits, strategies and scoring rules come from the server (`/api/public`) and must display as the server defines them.
- Currency is tokens, shown with the symbol used today.
- All existing routes, behavior and game rules must be preserved.
- Game rules text lives in the rules page and the TRAITS/STRATS tables in the client.

## Brand Commitments
- The product name is "FPP Fantasy" and does not change.
- The current header image is the FIRST Robotics Competition logo, which belongs to FIRST and is not an FPP mark. The user has chosen to replace it with an original FPP mark.

## Evidence on Hand
- 12 seeded starter robots for fresh installs; robot images are served from `/api/robot-image/:id`.
- No testimonials, player counts or usage numbers exist; none may be invented.

## Product Principles
- The match is the main event: live state, timers and scores are glanceable on a phone in the stands.
- The robots are the assets: every robot is shown with its tier, traits and image before anything decorative.
- Players are insiders: use FRC vocabulary directly rather than explaining it away; teach only the game's own rules.
- Fairness is visible: hidden scores, unlock timings and bracket state are shown plainly, never obscured.

## Accessibility & Inclusion
No product-specific standard was stated. Target WCAG 2.2 AA, with legible text on phones used in bright venues.
