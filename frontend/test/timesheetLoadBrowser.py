"""Run after npm run build with Python Playwright and installed Chrome."""
import base64
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


def main():
    dist = Path(__file__).resolve().parents[1] / "dist"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=dist)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            page = browser.new_page()
            state = {"status": 200, "minutes": 195}
            posts = []

            def handle(route):
                req = route.request
                if not req.url.startswith(origin + "/"):
                    return route.abort()
                if req.method != "GET":
                    posts.append(req.method)
                    return route.abort()
                if "/api/teamwork/timesheets?" in req.url:
                    totals = {"2026-12-01": state["minutes"]}
                    return route.fulfill(status=state["status"], json={"dailyTotals": totals})
                if "/api/teamwork/events?" in req.url:
                    return route.fulfill(json={"events": [{"id": "test", "title": "Synthetic event", "duration_minutes": 30}], "query": {"source": "teamwork"}})
                if "/api/teamwork/projects?" in req.url:
                    return route.fulfill(json={"projects": []})
                if "/api/" in req.url:
                    return route.fulfill(status=404, json={})
                return route.continue_()

            jwt = lambda fields: base64.urlsafe_b64encode(json.dumps(fields).encode()).decode().rstrip("=")
            page.route("**/*", handle)
            page.add_init_script(f"localStorage.setItem('auth_token', '{jwt({'alg': 'HS256'})}.{jwt({'email': 'test@example.invalid'})}.fixture')")
            page.goto(origin)
            expect(page.get_by_text("3.25h / 40.0h")).to_be_visible()
            expect(page.get_by_text("Synthetic event", exact=True)).to_be_visible()
            week = page.locator('input[type="date"]')
            old_week = week.input_value()
            week.fill("2026-11-30" if old_week != "2026-11-30" else "2026-12-07")
            plan = page.get_by_role("button", name="Plan 40h Fill")
            submit = page.get_by_role("button", name="Submit Matched")
            load = page.get_by_role("button", name="Load Events")
            expect(plan).to_be_disabled()
            expect(submit).to_be_disabled()
            expect(page.get_by_text("3.25h / 40.0h")).to_have_count(0)
            state["status"] = 502
            load.click()
            expect(page.get_by_text("failed: 502", exact=False)).to_be_visible()
            expect(page.get_by_text("Timesheet totals unavailable", exact=False)).to_be_visible()
            expect(page.get_by_text("Synthetic event", exact=True)).to_have_count(0)
            expect(plan).to_be_disabled()
            expect(submit).to_be_disabled()
            state.update(status=200, minutes=2295)
            load.click()
            expect(page.get_by_text("38.25h / 40.0h")).to_be_visible()
            expect(plan).to_be_enabled()
            expect(submit).to_be_enabled()
            state["status"] = 502
            load.click()
            expect(page.get_by_text("failed: 502", exact=False)).to_be_visible()
            expect(page.get_by_text("38.25h / 40.0h")).to_have_count(0)
            expect(plan).to_be_disabled()
            expect(submit).to_be_disabled()
            assert not posts, posts
            print("Chrome: week switch, 502, recovery and same-week refresh passed; zero POSTs")
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()
