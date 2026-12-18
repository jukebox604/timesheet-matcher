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
                    assert req.url == origin + '/api/teamwork/submit-matched'
                    posts.append(req.post_data_json)
                    return route.fulfill(status=502, json={})
                if "/api/teamwork/timesheets?" in req.url:
                    totals = {"2026-12-01": state["minutes"]}
                    return route.fulfill(status=state["status"], json={"dailyTotals": totals})
                if "/api/teamwork/events?" in req.url:
                    return route.fulfill(json={"events": [{"id": "test", "title": "Synthetic event", "duration_minutes": 30, "start": "2026-12-09T12:00:00-08:00"}, {"id": "overlap", "title": "Overlapping event", "duration_minutes": 30, "start": "2026-12-09T12:00:00-08:00"}, {"id": "logged", "title": "Logged fixture", "duration_minutes": 30, "mappedTaskIds": [41]}], "query": {"source": "teamwork"}})
                if "/api/teamwork/projects?" in req.url:
                    return route.fulfill(json={"projects": [{"id": 42, "name": "Synthetic Project"}, {"id": 860264, "name": "DG | Temp Time"}]})
                if "/tasks?" in req.url:
                    return route.fulfill(json={"tasks": [{"id": 41, "name": "Synthetic Task"}]})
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
            state['status'] = 200
            load.click()
            checkbox = page.get_by_role('checkbox', name='Billable: Synthetic event')
            expect(checkbox).to_be_checked()
            expect(page.get_by_role('checkbox', name='Billable: Logged fixture')).to_have_count(0)
            checkbox.uncheck()
            load.click()
            expect(checkbox).not_to_be_checked()
            card = page.locator('.event-card').filter(has_text='Synthetic event')
            project = card.locator('select').filter(has=page.locator('option[value="860264"]'))
            task = card.locator('select').filter(has=page.locator('option[value="41"]'))
            project.select_option('860264')
            expect(checkbox).to_be_disabled()
            expect(checkbox).not_to_be_checked()
            project.select_option('42')
            expect(checkbox).to_be_enabled()
            expect(checkbox).not_to_be_checked()
            task.select_option('41')
            card.get_by_role('button', name='Match', exact=True).click()
            overlap = page.locator('.event-card').filter(has_text='Overlapping event')
            overlap.locator('select').filter(has=page.locator('option[value="42"]')).select_option('42')
            overlap.locator('select').filter(has=page.locator('option[value="41"]')).select_option('41')
            overlap.get_by_role('button', name='Match', exact=True).click()
            skip = overlap.get_by_role('checkbox', name='Skip this event: Overlapping event')
            expect(page.get_by_text('1.5h imported calendar time', exact=False)).to_be_visible()
            skip.check()
            expect(overlap.get_by_text('Skipped', exact=True)).to_be_visible()
            expect(overlap.get_by_role('button', name='Match', exact=True)).to_have_count(0)
            expect(page.get_by_text('1h imported calendar time', exact=False)).to_be_visible()
            expect(page.get_by_role('checkbox', name='Skip this event: Logged fixture')).to_have_count(0)
            submit.click()
            expect(page.get_by_text('failed: 502', exact=False)).to_be_visible()
            assert [e['eventId'] for e in posts[0]['entries']] == ['test']
            assert [e['isBillable'] for e in posts[0]['entries']] == [False]
            expect(checkbox).not_to_be_checked()
            checkbox.check()
            submit.click()
            expect(page.get_by_text('failed: 502', exact=False)).to_be_visible()
            assert len(posts) == 2 and [e['isBillable'] for e in posts[1]['entries']] == [True]
            load.click()
            expect(skip).to_be_checked()
            expect(page.get_by_text('1h imported calendar time', exact=False)).to_be_visible()
            skip.uncheck()
            expect(overlap.get_by_role('button', name='Match', exact=True)).to_be_visible()
            expect(page.get_by_text('1.5h imported calendar time', exact=False)).to_be_visible()
            assert len(posts) == 2
            print("Chrome: overlapping skip, reload retention, undo and submitted event IDs passed")
            print("Chrome: stale totals, write guards, billing refresh retention, Temp Time and exact false/true payloads passed; only mocked POSTs")
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()