"""Session evidence, independent of GP training rows and model variance.

Cells use the closest bin centre within the outer half-bin edges. Clamping a
distant sample onto an edge would give that cell undeserved support. Samples
may still inform the regression without qualifying as evidence on this grid.
"""

from __future__ import annotations

from hashlib import sha256

import numpy as np

# Match the cumulative coverage tracker on hit count. A repeat on another
# pull is additionally required before a cell can get a high confidence badge.
MIN_HITS = 3
MIN_PULLS = 2
# Same units as the default convergence limit. This is a conservative
# consistency check against logged values, not a calibrated accuracy bound.
MAX_RMSE = 1.0


def _index(bins: np.ndarray, value: float) -> int | None:
    if len(bins) == 1:
        return 0 if value == bins[0] else None
    if (
        value < bins[0] - (bins[1] - bins[0]) / 2
        or value > bins[-1] + (bins[-1] - bins[-2]) / 2
    ):
        return None
    return int(np.argmin(np.abs(bins - value)))


class MeasurementSupport:
    """Retain grid-sized aggregates even as individual GP rows are pruned."""

    def __init__(self, rpm_bins: np.ndarray, map_bins: np.ndarray):
        self.rpm_bins = rpm_bins
        self.map_bins = map_bins
        shape = (len(rpm_bins), len(map_bins))
        self.hits = np.zeros(shape, dtype=np.int64)
        self.first_pull = np.zeros(shape, dtype=np.int64)
        self.repeated = np.zeros(shape, dtype=bool)
        self.mean_ve = np.zeros(shape, dtype=float)
        self.m2 = np.zeros(shape, dtype=float)
        self.pulls: set[int] = set()
        self.batches: set[str] = set()
        self.simulation_used = False

    def cell(self, rpm, kpa):
        i = _index(self.rpm_bins, rpm)
        j = _index(self.map_bins, kpa)
        return None if i is None or j is None else (i, j)

    @property
    def supported(self):
        return (self.hits >= MIN_HITS) & self.repeated & (not self.simulation_used)

    def record(self, obs):
        if obs.pull_number == -1:
            return
        if obs.simulated:
            self.simulation_used = True
            return
        index = self.cell(obs.rpm, obs.map_kpa)
        if index is None:
            return
        self.hits[index] += 1
        # Welford's running sum of squared deviations, including pruned rows.
        delta = obs.ve_delta - self.mean_ve[index]
        self.mean_ve[index] += delta / self.hits[index]
        self.m2[index] += delta * (obs.ve_delta - self.mean_ve[index])
        # Standalone unnumbered observations count as visits only.
        number = obs.pull_number
        if number is None or number <= 0:
            return
        self.pulls.add(int(number))
        if self.first_pull[index] == 0:
            self.first_pull[index] = number
        elif self.first_pull[index] != number:
            self.repeated[index] = True

    def accept_batch(self, rows):
        """An exact replay of a file must not masquerade as another pull."""
        samples = np.asarray(
            [(o.rpm, o.map_kpa, o.ve_delta) for o in rows], dtype="<f8"
        )
        order = np.lexsort(samples.T)
        fingerprint = sha256(samples[order].tobytes()).hexdigest()
        if fingerprint in self.batches:
            return False
        self.batches.add(fingerprint)
        return True

    def rms_error(self, prediction, index=None):
        """RMS difference in VE points from all logged values in a sampled cell."""
        key = Ellipsis if index is None else index
        variance = self.m2[key] / np.maximum(1, self.hits[key])
        return np.sqrt(variance + np.square(prediction - self.mean_ve[key]))

    def confidence(self, raw, prediction, index=None):
        # The GP can have tiny variance even far from real data. Keep its raw
        # uncertainty for diagnostics, but cap the operator-facing badge.
        key = Ellipsis if index is None else index
        hits = self.hits[key]
        supported = self.supported[key] & (self.rms_error(prediction, index) < MAX_RMSE)
        ceiling = np.where(supported, 95.0, np.where(hits > 0, 60.0, 20.0))
        return np.minimum(raw, ceiling)

    def to_dict(self):
        return {
            "hits": self.hits.tolist(),
            "first_pull": self.first_pull.tolist(),
            "repeated": self.repeated.tolist(),
            "mean_ve": self.mean_ve.tolist(),
            "m2": self.m2.tolist(),
            "pulls": sorted(self.pulls),
            "batches": sorted(self.batches),
            "simulation_used": self.simulation_used,
        }

    def restore(self, data):
        for name in ("hits", "first_pull", "repeated", "mean_ve", "m2"):
            target = getattr(self, name)
            values = np.asarray(data[name], dtype=target.dtype)
            if values.shape != target.shape or not np.isfinite(values).all():
                raise ValueError("Invalid measurement support grid")
            target[:] = values
        if (self.hits < 0).any() or (self.m2 < 0).any():
            raise ValueError("Invalid measurement statistics")
        self.pulls = set(data["pulls"])
        self.batches = set(data["batches"])
        self.simulation_used = bool(data["simulation_used"])
