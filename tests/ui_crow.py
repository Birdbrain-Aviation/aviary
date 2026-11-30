import asyncio
import os
from playwright.async_api import async_playwright

# use the system Chrome when there is one, else Playwright's own browser
CHROME = {"executable_path": "/usr/bin/google-chrome"} if os.path.exists("/usr/bin/google-chrome") else {}
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**CHROME, args=["--no-sandbox"])
        pg = await b.new_page(viewport={"width": 1480, "height": 940})
        errs = []
        pg.on("console", lambda m: errs.append(f"{m.type}: {m.text}") if m.type in ("error",) else None)
        pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        await pg.goto("http://127.0.0.1:47740/")
        await pg.wait_for_timeout(1200)
        await pg.screenshot(path="tests/shots/crow_start.png")
        # the example dual-deploy rocket has no shape: give it one
        await pg.select_option(".study-head select", "example-dual")
        await pg.wait_for_timeout(400)
        add = pg.locator("button:has-text('Add a shape to every stage')")
        if await add.count(): await add.click()
        await pg.wait_for_timeout(1200)
        await pg.screenshot(path="tests/shots/crow_rocket.png", full_page=True)
        # goals in plain words
        await pg.click(".tabs button:has-text('Goals')")
        await pg.fill("textarea.goal-text", "apogee 2000 ft, land under 25 ft/s, drift under 2000 ft")
        await pg.click("button:has-text('Read goals')")
        await pg.wait_for_timeout(400)
        await pg.screenshot(path="tests/shots/crow_goals.png")
        # a short run
        await pg.click(".tabs button:has-text('Flight day')")
        await pg.fill("label.field:has-text('Flights per run') input", "120")
        await pg.press("label.field:has-text('Flights per run') input", "Tab")
        await pg.wait_for_timeout(300)
        await pg.screenshot(path="tests/shots/crow_day.png")
        await pg.click(".tabs button:has-text('Results')")
        await pg.click("button:has-text('Run the study')")
        await pg.wait_for_selector(".result-tiles", timeout=60000)
        await pg.wait_for_timeout(1500)
        await pg.screenshot(path="tests/shots/crow_results.png", full_page=True)
        passed = await pg.locator(".result-tiles .tile").first.inner_text()
        print("results:", passed.replace("\n", " "))
        # iteration mode: fin span and main parachute size, 40 flights per design
        await pg.click(".tabs button:has-text('Iteration')")
        await pg.wait_for_timeout(400)
        for label in ("Fin span", "Main diameter"):
            row = pg.locator(".vary-table tr", has_text=label).first
            if await row.count(): await row.locator("input[type=checkbox]").check()
        await pg.fill("label.field:has-text('Flights per design') input", "40")
        await pg.press("label.field:has-text('Flights per design') input", "Tab")
        await pg.click("button:has-text('Start')")
        await pg.wait_for_timeout(8000)
        await pg.click("button:has-text('Stop and keep the best')")
        await pg.wait_for_selector("button:has-text('Start over')", timeout=30000)
        await pg.wait_for_timeout(800)
        await pg.screenshot(path="tests/shots/crow_iteration.png", full_page=True)
        print("iteration:", (await pg.locator(".panel-head:has-text('Iteration') .note, .panel-head:has-text('Iteration') span span").first.inner_text()))
        # the study was saved to the Crow Studies folder
        print("studies listed:", await pg.locator(".lib-item").count())
        await pg.click("button:has-text('Night')")
        await pg.click(".tabs button:has-text('Rocket')")
        await pg.wait_for_timeout(800)
        await pg.screenshot(path="tests/shots/crow_night.png")
        print("\n".join(errs) or "no console errors")
        await b.close()
asyncio.run(main())
