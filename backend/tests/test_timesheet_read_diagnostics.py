from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

import app.main as main


REQUEST = httpx.Request("GET", "https://provider.invalid/?private=SECRET_CANARY")
SUMMARY = "/api/teamwork/timesheets?startDate=2026-11-30&endDate=2026-12-04"


def mock_teamwork(monkeypatch, result):
    monkeypatch.setattr(main, "get_teamwork_settings", lambda: SimpleNamespace(
        has_credentials=True, user_id=None, site="provider.invalid"
    ))

    def get_timesheets(**kwargs):
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(main, "TeamworkClient", lambda **kwargs: SimpleNamespace(
        get_timesheets=get_timesheets
    ))


@pytest.mark.parametrize(("error", "reason", "status"), [
    (httpx.ReadTimeout("SECRET_CANARY", request=REQUEST), "timeout", 0),
    (httpx.ConnectError("SECRET_CANARY", request=REQUEST), "transport", 0),
    (httpx.HTTPStatusError("SECRET_CANARY", request=REQUEST,
                           response=httpx.Response(429, request=REQUEST)), "http_status", 429),
    (ValueError("SECRET_CANARY"), "response_validation", 0),
])
def test_provider_failures_log_only_bounded_diagnostics(monkeypatch, caplog, error, reason, status):
    mock_teamwork(monkeypatch, error)
    response = TestClient(main.app).get(SUMMARY)
    assert response.status_code == 502
    assert response.json() == {"detail": "Teamwork timesheet lookup failed"}
    assert f"layer=teamwork reason={reason} upstream_status={status} elapsed_ms=" in caplog.text
    assert "layer=backend reason=http_status status=502 elapsed_ms=" in caplog.text
    assert "SECRET_CANARY" not in caplog.text + response.text
    assert "2026-11-30" not in caplog.text


def test_success_keeps_totals_and_does_not_emit_failure_diagnostics(monkeypatch, caplog):
    mock_teamwork(monkeypatch, {"timesheets": [], "meta": {"dailyTotals": {"2026-12-01": 60}}})
    response = TestClient(main.app).get(SUMMARY)
    assert response.status_code == 200
    assert response.json()["creditedDailyTotals"] == {"2026-12-01": 60}
    assert "timesheet_lookup" not in caplog.text


def test_backend_calculation_failure_is_distinct(monkeypatch, caplog):
    mock_teamwork(monkeypatch, {"timesheets": [], "meta": {"dailyTotals": {"2026-12-01": "SECRET_CANARY"}}})
    response = TestClient(main.app).get(SUMMARY)
    assert response.status_code == 500
    assert "no-store" in response.headers["cache-control"]
    assert "layer=backend reason=unhandled status=500 elapsed_ms=" in caplog.text
    assert "layer=teamwork" not in caplog.text
    assert "SECRET_CANARY" not in caplog.text + response.text
