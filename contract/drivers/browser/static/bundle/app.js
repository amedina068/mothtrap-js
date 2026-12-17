// The same bundle under two hashed names: app-aaaa1111.js and app-bbbb2222.js.
function chargeCard() {
  throw new Error("contract browser_bundle_hash");
}
setTimeout(chargeCard, 0);
setTimeout(async () => {
  await Rustybar.flush(5000);
  window.__DONE = true;
}, 100);
