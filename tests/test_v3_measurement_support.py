"""Regression cases for measured support. All fixtures are synthetic and offline."""

import json

import numpy as np
import pytest

from dynoai_v3.gp_surrogate import VESurrogate
from dynoai_v3.session_orchestrator import TuningSession
from dynoai_v3.template_library import HardwareConfig


@pytest.fixture
def session(tmp_path):
    config = HardwareConfig(
        engine_family="m8_114",
        displacement_ci=114,
        cam_spec="stock",
        exhaust_type="stock",
    )
    s = TuningSession(
        config,
        templates_dir=tmp_path / "templates",
        constraints_dir=tmp_path / "limits",
        calibration_library_dir=tmp_path / "library",
    )
    s.initialize(skip_template_seed=True)
    return s


@pytest.fixture
def service(session, monkeypatch):
    from api.services import v3_session_service as svc

    monkeypatch.setitem(svc._sessions, session.session_id, session)
    return svc


def sweep(s):
    rpm = s.surrogate.rpm_bins
    return rpm, np.full_like(rpm, 100.0), np.linspace(95.0, 96.0, len(rpm))


def grid(s, offset=0.0):
    model = s.surrogate
    r, k = np.meshgrid(model.rpm_bins, model.map_bins, indexing="ij")
    return (
        np.repeat(r, 2),
        np.repeat(k, 2),
        np.linspace(95.0, 95.01, r.size * 2) + offset,
    )


def test_low_variance_sweep_cannot_finish_map(session):
    # Previously all 90 cells scored 95, including 80 with zero samples.
    run = session.ingest_pull(*sweep(session))
    cs = run.convergence
    assert cs.total_cells == 90 and cs.observed_cells == 10
    assert cs.supported_cells == 0 and cs.measured_pulls == 1
    assert not cs.converged and cs.estimated_pulls_remaining is None
    assert cs.blocked_reasons and not cs.coverage_ready
    g = session.surrogate
    pred = g.predict_full_map()
    assert (pred.confidence_map[g.evidence.hits == 0] == 20).all()
    assert (pred.confidence_map[g.evidence.hits > 0] <= 60).all()
    assert g.predict(3000, 100).confidence <= 60
    assert g.predict(3000, 50).confidence == 20
    assert g.predict(9900, 100).confidence == 20
    with pytest.raises(ValueError, match="incomplete"):
        session.finalize(pred.ve_map)


def test_sparse_repeats_support_only_measured_cells(session):
    r, k, v = sweep(session)
    for n in range(3):
        cs = session.ingest_pull(r, k, v + n * 0.01).convergence
        if n < 2:
            assert cs.supported_cells == 0
    assert cs.measured_pulls == 3 and cs.supported_cells == 10
    assert not cs.converged and cs.estimated_pulls_remaining is None
    g = session.surrogate
    assert (g.predict_full_map().confidence_map[g.evidence.hits == 0] == 20).all()


def test_complete_repeats_survive_pruning_and_restore(session, tmp_path):
    first = session.ingest_pull(*grid(session))
    assert first.convergence.supported_cells == 0
    run = session.ingest_pull(*grid(session, 0.02))
    assert run.convergence.converged and run.convergence.estimated_pulls_remaining == 0
    assert run.next_suggestion is None
    g = session.surrogate
    assert g.observation_count < g.evidence.hits.sum() == 360
    assert g.evidence.supported.all() and (g.evidence.hits == 4).all()
    assert (g.predict_full_map().confidence_map == 95).all()
    assert g.predict(3000, 100).confidence == 95

    path = tmp_path / "model.json"
    g.save_state(path)
    restored = VESurrogate.load_state(path)
    assert restored.evidence.supported.all() and restored.evidence.pulls == {1, 2}
    assert restored.add_pull_data(*grid(session), pull_number=3) == 0
    assert (restored.predict_full_map().confidence_map == 95).all()
    state = json.loads(path.read_text())
    del state["measurement_support"]
    path.write_text(json.dumps(state))
    legacy = VESurrogate.load_state(path)
    assert not legacy.evidence.hits.any()
    assert legacy.predict_full_map().confidence_map.max() == 20


def test_duplicates_invalid_and_off_grid_do_not_invent_coverage(session):
    r, k, v = grid(session)
    session.ingest_pull(r, k, v)
    for idx in (slice(None), slice(None, None, -1)):
        replay = session.ingest_pull(r[idx], k[idx], v[idx])
        assert replay.pull_number == 1 and not replay.observations_added
    with pytest.raises(ValueError):
        session.ingest_pull(r[:-1], k, v)
    rejected = session.ingest_pull(
        [np.inf, 3000, 0, 3000], [60, 60, 60, np.nan], [95, 500, 95, 95]
    )
    assert rejected.pull_number == 1 and rejected.observations_added == 0
    off = session.ingest_pull([7000, 3000], [60, 200], [95, 95])
    assert off.convergence.measured_pulls == 1
    assert not off.convergence.converged
    assert (session.surrogate.evidence.hits == 2).all()


def test_disagreement_after_pruning_blocks_false_completion(session):
    session.ingest_pull(*grid(session, -8))
    cs = session.ingest_pull(*grid(session)).convergence
    assert (
        cs.coverage_ready and not cs.converged and cs.estimated_pulls_remaining is None
    )
    assert session.surrogate.predict_full_map().confidence_map.max() <= 60


def test_good_mean_cannot_hide_scattered_readings(session, service):
    for delta in (-4.0, 4.0, 0.0):
        cs = session.ingest_pull(*grid(session, delta)).convergence
    g = session.surrogate
    pred = g.predict_full_map()
    assert np.max(np.abs(pred.ve_map - g.evidence.mean_ve)) < 0.1
    assert pred.confidence_map.max() <= 60
    assert g.predict(3000, 100).confidence <= 60
    assert cs.coverage_ready and not cs.converged
    data = service.get_uncertainty_map(session.session_id)
    assert np.min(data["logged_rmse_map"]) > 3.0


def test_veto_never_counts_as_measured(session, service):
    r, k, _ = grid(session)
    required = session.advisor.check_convergence().required_cells
    assert required > 0
    for point in zip(r, k):
        session.advisor.operator_veto(*point, reason="unavailable")
    assert service.suggest_next_pull(session.session_id) is None
    cs = session.advisor.check_convergence()
    assert cs.required_cells == required and not cs.converged
    with pytest.raises(ValueError):
        session.advisor.check_convergence(threshold=np.nan)


def test_seed_and_corrections_are_not_measurements(session, service):
    g = session.surrogate
    sid = session.session_id
    r, k = g.rpm_bins.tolist(), g.map_bins.tolist()
    table = np.full((len(r), len(k)), 95.0)
    service.import_base_ve(sid, table.tolist(), r, k)
    pred = g.predict_full_map()
    np.testing.assert_array_equal(pred.ve_map, table)
    assert pred.confidence_map.max() == 20
    out = service.import_corrections(sid, (table - 90).tolist(), r, k, "percentage")
    assert out["observations_added"] == 0 and out["convergence"]["observed_cells"] == 0
    assert not out["convergence"]["converged"] and not g.evidence.pulls
    assert session.ingest_pull(*sweep(session)).convergence.observed_cells == 10
    assert session._latest_corrections is None
    with pytest.raises(service.ValidationError):
        service.finalize_session(sid, table.tolist())


def test_quick_simulation_never_qualifies_for_template_or_apply(session, service):
    sid = session.session_id
    result = service.simulate_pull(sid, rpm=3000, map_kpa=70)
    cs = result["convergence"]
    assert cs["simulation_used"] and cs["observed_cells"] == cs["measured_pulls"] == 0
    assert not cs["converged"] and cs["estimated_pulls_remaining"] is None
    session.ingest_pull(*grid(session))
    session.ingest_pull(*grid(session, 0.02))
    response = service.get_uncertainty_map(sid)
    assert response["simulation_used"] and not np.any(response["supported_mask"])
    assert not session.converged
    with pytest.raises(service.ValidationError):
        service.materialize_run(sid)
    with pytest.raises(ValueError):
        session.finalize(response["ve_map"])


def test_afr_needs_aligned_base_and_finite_channels(session, service):
    sid = session.session_id
    for base in (None, [95], [95, np.nan], [95, -1]):
        with pytest.raises(service.ValidationError):
            service.ingest_pull(
                sid,
                [3000, 3500],
                [60, 70],
                afr=[14, 14],
                base_ve=base,
                target_afr=[14, 14],
            )
    with pytest.raises(service.ValidationError):
        service.ingest_pull(sid, [3000], [60], afr=[14], base_ve=[95])
    with pytest.raises(service.ValidationError):
        service.ingest_pull(sid, [3000], [60], afr=[100], base_ve=[95], target_afr=[14])
    assert session.surrogate.observation_count == 0
    run = service.ingest_pull(
        sid, [3000, 3500], [60, 70], afr=[14, 14], target_afr=[14, 14], base_ve=[95, 96]
    )
    assert run["observations_added"] == 2
    assert run["convergence"]["measured_pulls"] == 1


@pytest.fixture
def session_client(session, service):
    from flask import Flask

    from api.errors import register_error_handlers
    from api.routes.v3_session import v3_session_bp

    app = Flask(__name__)
    register_error_handlers(app)
    app.register_blueprint(v3_session_bp)
    client = app.test_client()
    url = f"/api/v3/session/{session.session_id}"
    return client, url


def test_flask_simulated_rows_cannot_become_evidence(session_client):
    client, url = session_client
    data = {"rpm": [3000] * 4, "map_kpa": [60] * 4, "ve": [95] * 4}
    invalid = client.post(url + "/pull", json={**data, "simulated": "false"})
    assert invalid.status_code == 400
    response = client.post(url + "/pull", json={**data, "simulated": True})
    assert response.status_code == 200
    status = response.get_json()["convergence"]
    assert status["simulation_used"] and status["observed_cells"] == 0
    assert status["measured_pulls"] == 0 and not status["converged"]
    assert client.post(url + "/materialize-run").status_code == 400


def test_flask_incomplete_stale_and_current_predictions(session, session_client):
    client, url = session_client
    for offset in (0.0, 0.02):
        r, k, v = grid(session, offset)
        response = client.post(
            url + "/pull",
            json={"rpm": r.tolist(), "map_kpa": k.tolist(), "ve": v.tolist()},
        )
        assert response.status_code == 200
        status = client.get(url + "/convergence").get_json()
        assert status == response.get_json()["convergence"]
        assert not status["simulation_used"] and status["minimum_hits"] == 3
        data = client.get(url + "/uncertainty").get_json()
        if offset == 0:
            assert (
                not status["coverage_ready"]
                and status["estimated_pulls_remaining"] is None
            )
            stale = {"ve_table_front": data["ve_map"]}
            assert client.post(url + "/finalize", json=stale).status_code in (400, 422)
    assert (
        status["coverage_ready"]
        and status["converged"]
        and status["measured_pulls"] == 2
    )
    assert np.all(data["supported_mask"]) and np.min(data["hit_count_map"]) == 4
    assert client.get(url + "/next-pull").get_json() is None
    assert client.post(url + "/finalize", json=stale).status_code in (400, 422)
    payload = {"ve_table_front": data["ve_map"]}
    assert client.post(url + "/finalize", json=payload).status_code == 200
    assert client.post(url + "/finalize", json=payload).status_code in (400, 422)
