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
            state = {"status": 200, "minutes": 195, "replies": iter(["created", "not-sent", "created", "lost"])}
            posts = []

            def handle(route):
                req = route.request
                if not req.url.startswith(origin + "/"):
                    return route.abort()
                if req.method != "GET":
                    assert req.url == origin + '/api/teamwork/submit-matched'
                    posts.append(req.post_data_json)
                    [entry] = req.post_data_json["entries"]
                    mode = next(state["replies"])
                    body = {"status": "ok", "created": [], "errors": [], "skipped": []}
                    if mode == "created":
                        body["created"].append({"eventId": entry["eventId"]})
                    elif mode == "not-sent":
                        body["status"] = "partial"
                        body["errors"].append({"eventId": entry["eventId"], "error": "Batch time limit reached; no Teamwork write sent for this entry."})
                    else:
                        return route.fulfill(status=502, json={})
                    return route.fulfill(json=body)
                if "/api/teamwork/timesheets?" in req.url:
                    totals = {"2026-12-01": state["minutes"]}
                    return route.fulfill(status=state["status"], json={"dailyTotals": totals})
                if "/api/teamwork/events?" in req.url:
                    if state.get("empty"):
                        return route.fulfill(json={"events": [], "query": {"source": "teamwork"}})
                    return route.fulfill(json={"events": [{"id": "test", "title": "Synthetic event", "duration_minutes": 30, "start": "2026-12-09T12:00:00-08:00"}, {"id": "overlap", "title": "Overlapping event", "duration_minutes": 30, "start": "2026-12-09T12:00:00-08:00"}, {"id": "logged", "title": "Logged fixture", "duration_minutes": 30, "mappedTaskIds": [41]}], "query": {"source": "teamwork"}})
                if "/api/teamwork/projects?" in req.url:
                    return route.fulfill(json={"projects": [{"id": 42, "name": "Synthetic Project"}, {"id": 860264, "name": "DG | Temp Time"}]})
                if "/tasks?" in req.url:
                    return route.fulfill(json={"tasks": [{"id": 41, "name": "Synthetic Task"}]})
                if "/api/teamwork/desk-tickets?" in req.url:
                    return route.fulfill(json={"tickets": [{"id": 4042, "subject": "Synthetic ticket", "projectIds": [42]}]})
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
            submit = page.get_by_role("button", name="Review & Submit")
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
            expect(submit).to_be_disabled()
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
            card.locator('select').filter(has=page.locator('option[value="4042"]')).select_option('4042')
            task.select_option('41')
            card.get_by_role('button', name='Match', exact=True).click()
            overlap = page.locator('.event-card').filter(has_text='Overlapping event')
            overlap.locator('select').filter(has=page.locator('option[value="42"]')).select_option('42')
            overlap.locator('select').filter(has=page.locator('option[value="41"]')).select_option('41')
            overlap.get_by_role('button', name='Match', exact=True).click()
            skip = overlap.get_by_role('checkbox', name='Skip this event: Overlapping event')
            skip.check()
            expect(page.get_by_text('1h imported calendar time', exact=False)).to_be_visible()
            expect(page.get_by_role('checkbox', name='Skip this event: Logged fixture')).to_have_count(0)
            selected = week.input_value()
            page.reload()
            expect(week).to_have_value(selected)
            expect(skip).to_be_checked()
            expect(checkbox).not_to_be_checked()
            expect(card.get_by_text('Staged', exact=True)).to_be_visible()
            expect(card.locator('select').filter(has=page.locator('option[value="4042"]'))).to_have_value('4042')
            expect(submit).to_be_enabled()
            assert not posts
            state['empty'] = True
            week.fill('2026-01-05')
            load.click()
            expect(page.get_by_text('Synthetic event', exact=True)).to_have_count(0)
            expect(plan).to_be_enabled()
            expect(submit).to_be_disabled()
            state['empty'] = False
            week.fill(selected)
            load.click()
            expect(skip).to_be_checked()
            skip.uncheck()
            submit.click()
            review = page.get_by_role('region', name='Review matched entries')
            expect(review.get_by_text('2 selected · 1h')).to_be_visible()
            review.get_by_role('checkbox', name='Overlapping event', exact=False).uncheck()
            expect(review.get_by_role('button', name='Submit 1 approved')).to_be_enabled()
            review.get_by_role('button', name='Cancel Review').click()
            assert not posts
            submit.click()
            review.get_by_role('button', name='Submit 2 approved').click()
            details = page.get_by_role('region', name='Matched submission details')
            expect(details.get_by_text('Not sent to Teamwork: Batch time limit reached', exact=False)).to_be_visible()
            expect(overlap.get_by_text('Staged', exact=True)).to_be_visible()
            expect(card.get_by_text('Already logged', exact=True)).to_be_visible()
            assert [[e['eventId'] for e in p['entries']] for p in posts] == [['test'], ['overlap']]
            assert posts[0]['entries'][0]['deskTicketId'] == 4042
            assert [p['entries'][0]['isBillable'] for p in posts] == [False, True]
            page.reload()
            expect(submit).to_be_enabled()
            submit.click()
            expect(review.get_by_role('checkbox')).to_have_count(1)
            review.get_by_role('button', name='Submit 1 approved').click()
            expect(overlap.get_by_text('Already logged', exact=True)).to_be_visible()
            expect(plan).to_be_enabled()
            assert [p['entries'][0]['eventId'] for p in posts] == ['test', 'overlap', 'overlap']
            # Reset synthetic local state to exercise a lost POST and reload.
            page.evaluate("for (const key of Object.keys(localStorage)) if (key.includes('timesheet.draft.v1:')) localStorage.removeItem(key)")
            page.reload()
            project.select_option('42')
            task.select_option('41')
            card.get_by_role('button', name='Match', exact=True).click()
            overlap.locator('select').filter(has=page.locator('option[value="42"]')).select_option('42')
            overlap.locator('select').filter(has=page.locator('option[value="41"]')).select_option('41')
            overlap.get_by_role('button', name='Match', exact=True).click()
            submit.click()
            review.get_by_role('button', name='Submit 2 approved').click()
            expect(details.get_by_text('Needs reconciliation:', exact=False)).to_be_visible()
            expect(card.get_by_text('Needs reconciliation', exact=True)).to_be_visible()
            page.reload()
            expect(card.get_by_text('Needs reconciliation', exact=True)).to_be_visible()
            expect(card.get_by_role('button', name='Match', exact=True)).to_be_disabled()
            expect(overlap.get_by_text('Staged', exact=True)).to_be_visible()
            submit.click()
            expect(review.get_by_role('checkbox')).to_have_count(1)
            expect(review.get_by_role('checkbox', name='Overlapping event', exact=False)).to_be_checked()
            assert len(posts) == 4 and posts[-1]['entries'][0]['eventId'] == 'test'
            print('Chrome: stale totals, billing, Desk, exact weekly draft isolation, approval, sequential POSTs, not-sent retry, and reload-safe uncertainty passed (mocked only)')
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()