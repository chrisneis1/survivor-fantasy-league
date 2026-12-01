// The things people do on the site, end to end on a phone. These change the test database, so they run in order.
import { expect, test } from "@playwright/test";
import { SCORING_TOKEN } from "./fixtures";
import { expectNoHorizontalOverflow, signInAsAdmin, signInAsPlayer, watchErrors } from "./helpers";

test.describe.configure({ mode: "serial" });

test("bottom navigation and the More sheet", async ({ page }) => {
  await page.goto("/survivor-50");
  const tabs = page.getByRole("navigation", { name: "Season sections" }).last();
  await expect(tabs.getByRole("link", { name: "Standings" })).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "More sections" }).click();
  const sheet = page.getByRole("dialog", { name: "More sections" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await page.getByRole("button", { name: "More sections" }).click();
  await sheet.getByRole("link", { name: "Rules" }).click();
  await expect(page).toHaveURL(/\/survivor-50\/rules$/);
  await expect(sheet).toBeHidden();
});

test("switching season from the header", async ({ page }) => {
  await page.goto("/survivor-50/teams");
  await page.getByRole("button", { name: /Switch season/ }).click();
  await page.getByRole("link", { name: /Demo Season/ }).click();
  await expect(page).toHaveURL(/\/demo-active$/);
});

test("filtering who's available", async ({ page }) => {
  await page.goto("/demo-active/this-week");
  const rows = page.locator('ul[aria-live="polite"] > li');
  const all = await rows.count();
  await page.getByRole("button", { name: /^Selectable/ }).click();
  await expect(page).toHaveURL(/show=open/);
  const selectable = await rows.count();
  expect(selectable).toBeGreaterThan(0);
  expect(selectable).toBeLessThan(all);
  await expect(rows.getByText("Eliminated")).toHaveCount(0);
  await page.getByPlaceholder("Search castaway or tribe").fill("zzz-nobody");
  await expect(page.getByText("No castaways match.")).toBeVisible();
});

test("filtering the castaway directory", async ({ page }) => {
  await page.goto("/survivor-50/castaways");
  const cards = page.locator("main ul.grid > li");
  const all = await cards.count();
  await page.getByRole("button", { name: "Eliminated" }).click();
  const out = await cards.count();
  expect(out).toBeGreaterThan(0);
  expect(out).toBeLessThan(all);
});

test("the pick window copies who's up and who's next for the group chat", async ({ page, context }) => {
  const errors = watchErrors(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/demo-active/this-week");
  await page.getByRole("button", { name: "Copy for the group chat" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  const lines = text.split("\n");
  // Never the link first: iPhone Messages pastes text that starts with a link as the link alone.
  expect(lines[0]).toMatch(/^👉 Up now: .+ \(for .+\)$/);
  expect(lines[1]).toMatch(/^Pick here: https?:\/\/.+\/demo-active\/my$/);
  expect(lines[2]).toMatch(/^⏭️ Next: /);
  expect(text).toMatch(/✅ .+ took .+ for .+/);
  expect(errors).toEqual([]);
});

test("a player makes a replacement pick", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsPlayer(page, "/demo-active/my");
  await page.goto("/demo-active/my");
  await expect(page.getByText("You're up")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const pick = page.getByRole("button", { name: "Pick", exact: true }).first();
  const castaway = (await pick.locator("xpath=ancestor::li[1]").innerText()).split("\n")[0].trim();
  page.once("dialog", (d) => d.accept());
  await pick.click();
  // Its only open slot is filled, so the turn ends: the castaway joins the roster and the picker goes away.
  await expect(page.getByRole("listitem").filter({ hasText: castaway }).filter({ hasText: "slot" }).first()).toBeVisible();
  await expect(page.getByText("You're up")).toBeHidden();
  // Straight after picking: a big nudge to tell the group chat, with the update ready to copy.
  await expect(page.getByText("Pick locked in! Tell the group chat")).toBeVisible();
  await expect(page.getByText(new RegExp(`✅ .+ took ${castaway}`))).toBeVisible();
  await expect(page.getByRole("button", { name: /Copy & paste this in the group chat/ })).toBeVisible();

  // The pick shows up publicly straight away.
  await page.goto("/demo-active/this-week");
  const activity = page.locator("section", { has: page.getByRole("heading", { name: "Activity" }) });
  await expect(activity.getByText(castaway, { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("signing out from the account menu", async ({ page }) => {
  await signInAsPlayer(page, "/demo-active");
  await page.goto("/demo-active");
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("/");
  await page.goto("/demo-active");
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
});

test("commissioner pages load on a phone", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  for (const path of ["/admin", "/admin/users", "/admin/demo-active", "/admin/demo-active/setup", "/admin/demo-active/members", "/admin/demo-active/audit", "/admin/demo-active/draft", "/admin/demo-active/score/8", "/admin/survivor-51/setup", "/admin/survivor-44", "/admin/survivor-44/setup", "/admin/survivor-44/score/3", "/admin/survivor-43/members", "/admin/survivor-48/draft"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
  expect(errors).toEqual([]);
});

test("the commissioner scores an episode on a phone", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  await page.goto("/admin/demo-active/score/8");
  await expectNoHorizontalOverflow(page);

  // By rule: one rule down the whole cast, the quick way to enter a tribe-wide result.
  await page.getByRole("button", { name: "By rule" }).click();
  const rule = page.getByLabel("Rule", { exact: true });
  const option = rule.locator("option", { hasText: /immunity/i }).first();
  const value = (await option.getAttribute("value"))!;
  const ruleName = (await option.textContent())!.replace(/\s*\(.*\)$/, "").trim();
  await rule.selectOption(value);
  const box = page.getByRole("checkbox", { name: new RegExp(`^${ruleName} for `) }).first();
  const label = (await box.getAttribute("aria-label"))!;
  await box.check();
  await page.getByRole("button", { name: "Save progress" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Progress saved" })).toBeVisible();

  // Saved scoring survives a reload, and shows in the per-castaway view too.
  await page.reload();
  await page.getByRole("button", { name: "By rule" }).click();
  await page.getByLabel("Rule", { exact: true }).selectOption(value);
  await expect(page.getByRole("checkbox", { name: label, exact: true }).first()).toBeChecked();
  expect(errors).toEqual([]);
});

test("the slot builder says how many castaways each team will draft", async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto("/admin/survivor-51/setup");
  // Survivor 51 starts from Survivor 50's three tribes and has no cast yet, so every tribe counts.
  const perTribe = page.getByLabel("Picks from each tribe");
  await perTribe.fill("2");
  await page.getByLabel("Wild picks (any tribe)").fill("1");
  await expect(page.getByRole("status").filter({ hasText: "this builds 7 slots" })).toContainText("each team drafts 7 castaways");
  await expect(page.getByRole("button", { name: "Build 7 slots" })).toBeVisible();
  await perTribe.fill("1");
  await expect(page.getByRole("button", { name: "Build 4 slots" })).toBeVisible();
});

test("the commissioner can undo a draft back to setup", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  await page.goto("/admin/draft-demo");
  await expect(page.getByRole("heading", { name: "Undo the draft" })).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Undo the draft and go back to setup" }).click();
  await page.waitForURL("**/admin/draft-demo/setup");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Season setup");
  // Back in setup: the rosters are empty again and the draft can be launched afresh from Overview.
  await page.goto("/admin/draft-demo");
  await expect(page.getByRole("button", { name: "Launch to draft phase" })).toBeVisible();
  await expect(page.getByText("Each team drafts 4 castaways")).toBeVisible();
  expect(errors).toEqual([]);
});

test("changing your password lives on the account page, not My Team", async ({ page }) => {
  // Signed out, the account page sends you to sign in first.
  await page.goto("/account");
  await expect(page).toHaveURL(/\/login\?next=(%2F|\/)account$/);

  await signInAsPlayer(page, "/demo-active/my");
  await page.goto("/demo-active/my");
  await expect(page.getByLabel("Current password")).toHaveCount(0);

  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("banner").getByRole("link", { name: "Change password" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "Change password" })).toBeVisible();
  await expect(page.getByLabel("Current password")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("the commissioner adds the past seasons, and the Hall of Fame counts them", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/hall-of-fame");
  await expect(page.getByRole("link", { name: /Survivor 49/ })).toHaveCount(0);

  await signInAsAdmin(page);
  await page.getByRole("button", { name: "Add 1 past season" }).click();
  // The page refreshes with the season listed and the button gone.
  await expect(page.getByText("Every past season from the league's old spreadsheets is in the archive.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Survivor 49/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /past season/ })).toHaveCount(0);

  await page.goto("/hall-of-fame");
  const s49 = page.getByRole("link", { name: /Survivor 49/ });
  await expect(s49).toContainText("Shane");
  await page.getByRole("link", { name: /^\d+\s*Shane/ }).click();
  await expect(page).toHaveURL(/\/hall-of-fame\/shane$/);
  await expect(page.getByRole("link", { name: /Survivor 49/ })).toContainText("Champion");
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("the commissioner loads the researched Survivor 51 cast", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  await page.goto("/admin/survivor-51/setup");
  await expect(page.getByRole("heading", { name: "Researched cast" })).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Load 21 castaways" }).click();
  await expect(page.getByRole("heading", { name: "The researched cast is loaded" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Cast (21)" })).toBeVisible();
  await expect(page.getByText("Each team drafts 4 castaways")).toBeVisible();
  await expect(page.getByText("opening pick from Savu")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto("/survivor-51/castaways");
  await expect(page.getByText("Thien An")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the commissioner scores the premiere before the draft", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  await page.goto("/admin/survivor-51");
  // Only the next episode can be scored before the draft; later ones wait their turn.
  await expect(page.getByRole("button", { name: "Score before the draft" })).toHaveCount(1);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Score before the draft" }).click();
  await expect(page).toHaveURL(/\/admin\/survivor-51\/score\/1$/);
  await expect(page.getByText("Doesn't count toward standings")).toBeVisible();

  await page.getByRole("button", { name: "By rule" }).click();
  await page.getByLabel("Rule", { exact: true }).selectOption("exit");
  await page.getByRole("checkbox", { name: "Aaliyah: Voted out" }).check();
  await page.getByRole("button", { name: "Save progress" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Progress saved" })).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /^Publish / }).click();
  // Back on the overview: Episode 1 is published, the season is still waiting for its draft, and Episode 2 is next.
  await expect(page).toHaveURL(/\/admin\/survivor-51$/);
  await expect(page.getByRole("link", { name: "Edit scoring" })).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Launch to the draft phase" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Score before the draft" })).toHaveCount(1);

  // Aaliyah is out of the game, so she can't be drafted.
  await page.goto("/survivor-51/castaways/aaliyah");
  await expect(page.getByText(/Voted out/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("one tap fills a tribe's challenge result for everyone on it", async ({ page }) => {
  const errors = watchErrors(page);
  await signInAsAdmin(page);
  await page.goto("/admin/survivor-51");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Score before the draft" }).click();
  await expect(page).toHaveURL(/\/admin\/survivor-51\/score\/2$/);

  const toka = page.getByRole("group", { name: "Toka results" });
  const won = toka.getByRole("button", { name: /^Reward \+ immunity win \(team\): Won \/ 1st/ });
  await won.click();
  await expect(won).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "By rule" }).click();
  await page.getByLabel("Rule", { exact: true }).selectOption("rewardImmunity");
  const tokaRows = page.getByRole("region", { name: "Toka" }).getByRole("checkbox", { name: /: Won \/ 1st$/ });
  const savuRows = page.getByRole("region", { name: "Savu" }).getByRole("checkbox", { name: /: Won \/ 1st$/ });
  expect(await tokaRows.count()).toBeGreaterThan(5);
  for (const box of await tokaRows.all()) await expect(box).toBeChecked();
  for (const box of await savuRows.all()) await expect(box).not.toBeChecked();
  // Tiered: 2nd for Savu, at 2 points each; pressing Toka's again clears it.
  await page.getByRole("group", { name: "Savu results" }).getByRole("button", { name: /: 2nd \(\+2\)$/ }).click();
  for (const box of await page.getByRole("region", { name: "Savu" }).getByRole("checkbox", { name: /: 2nd$/ }).all()) await expect(box).toBeChecked();
  await won.click();
  await expect(won).toHaveAttribute("aria-pressed", "false");
  for (const box of await tokaRows.all()) await expect(box).not.toBeChecked();

  // Ticking "Voted out" also marks them voted out under Left the game, and unticking the exit clears both.
  await page.getByLabel("Rule", { exact: true }).selectOption("votedOut");
  await page.getByRole("checkbox", { name: "Voted out for Ana" }).check();
  await page.getByLabel("Rule", { exact: true }).selectOption("exit");
  const anaOut = page.getByRole("checkbox", { name: "Ana: Voted out" });
  await expect(anaOut).toBeChecked();
  await anaOut.uncheck();
  await page.getByLabel("Rule", { exact: true }).selectOption("votedOut");
  await expect(page.getByRole("checkbox", { name: "Voted out for Ana" })).not.toBeChecked();

  // A tribe swap: add the new tribe right here, and it shows up as a choice for every castaway.
  await page.getByText("Tribe swap or merge? Add the new tribe").click();
  await page.getByLabel("Tribe name").fill("Dina");
  await page.getByRole("button", { name: "Add tribe" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added tribe Dina" })).toBeVisible();
  await page.getByRole("button", { name: "By castaway" }).click();
  await page.locator("summary").filter({ hasText: "Kilby" }).click();
  // Ticking it moves Kilby straight into a Dina group (the list regroups by tribe), with its own tribe buttons.
  await page.getByRole("checkbox", { name: "Kilby is currently on Dina" }).click();
  await expect(page.getByRole("region", { name: "Dina" }).getByText("Kilby")).toBeVisible();
  await expect(page.getByRole("group", { name: "Dina results" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the weekly auto-scorer saves progress for the commissioner to review, and can't publish", async ({ page, request }) => {
  const url = "/api/auto-scoring/demo-active/9";
  const auth = { Authorization: `Bearer ${SCORING_TOKEN}` };
  expect((await request.get(url)).status(), "no token").toBe(401);
  expect((await request.get(url, { headers: { Authorization: "Bearer wrong" } })).status(), "wrong token").toBe(401);

  const brief = await (await request.get(url, { headers: auth })).json();
  expect(brief.episode).toMatchObject({ number: 9, state: "SCHEDULED", savedProgress: null });
  const castaway = brief.castaways[0].name as string;
  const immunity = (brief.rules as { key: string }[]).find((r) => r.key === "individualImmunity");
  expect(immunity).toBeTruthy();

  const bad = await request.put(url, { headers: auth, data: { rows: [{ castaway: "Nobody Here", inputs: {} }] } });
  expect(bad.status()).toBe(422);
  expect((await bad.json()).problems).toContain('Unknown castaway "Nobody Here".');

  const ok = await request.put(url, {
    headers: auth,
    data: { rows: [{ castaway, inputs: { individualImmunity: { on: true, note: "Won the final round" } } }], note: "Sources: test recap.\nCheck: who said the episode title." },
  });
  expect(ok.status()).toBe(200);
  // The published episode is off limits.
  expect((await request.put("/api/auto-scoring/demo-active/1", { headers: auth, data: { rows: [] } })).status()).toBe(409);

  await signInAsAdmin(page);
  await page.goto("/admin/demo-active");
  await expect(page.getByText("Auto-scored · review")).toBeVisible();
  await page.goto("/admin/demo-active/score/9");
  await expect(page.getByRole("heading", { name: /Score/ })).toBeVisible();

  // Once the commissioner saves it themselves, the auto-scorer can't overwrite it.
  await page.getByRole("button", { name: "Save progress" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Progress saved" })).toBeVisible();
  expect((await request.put(url, { headers: auth, data: { rows: [] } })).status()).toBe(409);
});
