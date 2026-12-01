const { test, expect } = require("@playwright/test");
const { copyPileFixture } = require("../combat-stills.js");

test.use({ viewport: { width: 1210, height: 834 }, deviceScaleFactor: 2 });

test("tapping the exposed lip of a Thopter heap reaches its copy group", async ({ page }) => {
  await page.route("**/copy-piles.json", (r) => r.fulfill({ json: copyPileFixture() }));
  await page.goto("/?script=copy-piles.json");
  await page.waitForFunction(() => window.__deckmaster?.seats().length > 0);
  await page.evaluate(() => window.__deckmaster.ready);
  await expect.poll(() => page.evaluate(() => {
    const dm = window.__deckmaster;
    return !!dm.scene.inspect()?.pieces.length && dm.settled();
  }), { timeout: 30_000 }).toBe(true);
  const hit = await page.evaluate(() => {
    const dm = window.__deckmaster, { pick, under } = dm.scene;
    const group = pick(695, 542);
    return { id: group?.id, drawn: under(695, 542), name: group ? dm.card(group.members[0])?.name : null, count: group?.members.length };
  });
  expect(hit).toEqual({ id: hit.drawn, drawn: expect.any(String), name: "Thopter", count: 99 });
});
