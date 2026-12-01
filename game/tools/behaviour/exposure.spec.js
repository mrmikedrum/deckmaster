// The battle focus uses printed cards while their table pieces stay on their own leaf.
const { test, expect } = require("./harness.js");
const { MOMENTS, design } = require("../combat-stills.js");

test("six attackers stand on printed faces without lifting their table pieces", async ({ page }) => {
  const envelope = MOMENTS["attacked-by-six"].env;
  const ids = envelope.view.combat.attackers.map((a) => a.id);
  await page.route("**/exposure-scenario.json", (r) => r.fulfill({ json: { catalog: design.catalog, envelopes: [envelope] } }));
  await page.goto("index.html?script=exposure-scenario.json");
  await page.waitForFunction(() => window.__deckmaster && window.__deckmaster.seats().length > 0, null, { timeout: 30000 });
  await page.evaluate(() => window.__deckmaster.ready);
  const faces = page.locator(".battle-focus .fable-card.attacker img");
  await expect(faces).toHaveCount(ids.length);
  await expect.poll(() => faces.evaluateAll((images) => images.every((img) => img.complete && img.naturalWidth > 0)), { timeout: 15000 }).toBe(true);
  const lifted = await page.evaluate((cards) => [...window.__deckmaster.plan().seats.values()]
    .some((seat) => seat.units.some((unit) => unit.fighting && unit.members.some((id) => cards.includes(id)))), ids);
  expect(lifted).toBe(false);
});
