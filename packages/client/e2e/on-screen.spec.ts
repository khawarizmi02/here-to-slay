import { expect, test, type Page } from "@playwright/test";
import { boardTargets, clickFirst, gameOver, hand, skipAnimations } from "./play.js";

// What the board asks must be in the window before anyone looks for it. These
// check where it is before clicking: Playwright scrolls to what it clicks.

/** Seeds a game in which Alice soon picks a card from the whole deck. */
const DECK_PICK_SEED = "item-1";
/** Seeds a game in which Alice soon plays an item that could go on more than one hero. */
const ITEM_SEED = "item-5";

const picker = (page: Page) => page.getByRole("region", { name: /^Equip / });
const decision = (page: Page) => page.locator(".decision");

/** Plays Alice's seeded game, cards from her hand first, until `there` says to stop. */
async function playUntil(page: Page, seed: string, there: () => Promise<boolean>): Promise<void> {
  await page.goto(`/?seed=${seed}`);
  await skipAnimations(page);
  await page.getByLabel("Your name").fill("Alice");
  await page.getByRole("button", { name: "Play on this device" }).click();
  // A long game, so it isn't over first.
  await page.getByLabel("Monsters to win").fill("9");
  await page.getByRole("button", { name: "Add a bot" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "Start game" }).click();

  const [pass, option, ...others] = boardTargets(page);
  const playable = hand(page).getByRole("button").and(page.locator(":enabled")).first();
  for (let step = 0; step < 200; step++) {
    await expect(others.reduce((any, t) => any.or(t), pass!.or(option!)).or(gameOver(page)).first()).toBeVisible();
    if (await there()) return;
    const asked = (await pass!.isVisible()) || (await option!.isVisible());
    // The table may move on between looking and clicking: then look again.
    if (!asked && (await playable.isVisible())) await playable.click({ timeout: 500 }).catch(() => {});
    else await clickFirst(page);
  }
  throw new Error("The seeded game never got there");
}

for (const viewport of [
  { width: 840, height: 784 },
  { width: 390, height: 844 },
]) {
  test.describe(`in a ${viewport.width} by ${viewport.height} window`, () => {
    test.use({ viewport });

    test("a Decision with more options than fit scrolls within the window", async ({ page }) => {
      await playUntil(page, DECK_PICK_SEED, async () => (await decision(page).getByRole("button").count()) > 15);
      await expect(decision(page)).toBeInViewport({ ratio: 1 });
      await decision(page).getByRole("button").last().click();
      await expect(decision(page)).toHaveCount(0);
    });

    test("the choice of a hero for an item is in the window, over the zoomed card", async ({ page }) => {
      await playUntil(page, ITEM_SEED, () => picker(page).isVisible());
      await expect(picker(page)).toBeInViewport({ ratio: 1 });
      const layer = (selector: string) => page.locator(selector).evaluate((el) => Number(getComputedStyle(el).zIndex));
      // The pointer still rests on the card just played, so its zoom is open.
      expect(await layer(".targets")).toBeGreaterThan(await layer(".card-zoom"));
      await picker(page).getByRole("button").first().click();
      await expect(picker(page)).toHaveCount(0);
    });
  });
}
