'use strict';
// Turns the configured Spotify link (SPOTIFY_PLAYLIST_URL) into its embed URL.
// Accepts a share link to a playlist, album or track, or a spotify: URI.
// Returns null when unset or unrecognised, which hides the player.
exports.spotifyEmbed = raw => {
  const m = String(raw || '').trim().match(/^(?:https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?|spotify:)(playlist|album|track)[/:]([A-Za-z0-9]{10,40})(?:[/?#].*)?$/i);
  return m ? `https://open.spotify.com/embed/${m[1].toLowerCase()}/${m[2]}?theme=0` : null;
};
