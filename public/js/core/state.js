// Shared client state. One mutable object, imported wherever it is needed.
export const S = {
  me: null,          // signed-in user from /api/me
  meError: false,    // /api/me failed at boot (server busy) — not the same as signed out
  pub: null,         // public game data from /api/public (robots, ranks, traits, divisions)
  cart: [],          // roster being built by a signed-out visitor
  offset: 0,         // server clock minus client clock, in ms
  page: {},          // state of the page being shown
  imgv: Date.now()   // cache-buster for robot images
};

try { S.cart = JSON.parse(sessionStorage.getItem('cart') || '[]'); } catch (e) { /* storage blocked: start empty */ }
export const saveCart = () => { try { sessionStorage.setItem('cart', JSON.stringify(S.cart)); } catch (e) { /* storage blocked */ } };
