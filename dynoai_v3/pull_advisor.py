"""
DynoAI v3.0 — Next-Pull Advisor
==================================

Bayesian active learning for dyno test planning.  Instead of the
operator guessing which pull to do next, the system examines the GP
uncertainty map and recommends the single most informative operating
point.

Importance Weighting:
    - WOT cells (MAP > 90 kPa):   3x weight (power-critical)
    - Cruise cells (MAP 40-70):    2x weight (most time spent)
    - All other cells:             1x weight

Author: Thunderhorse Tuning / DynoAI
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from enum import Enum
from typing import List, Optional, Tuple

import numpy as np
from numpy.typing import NDArray

from .gp_surrogate import VESurrogate
from .measurement_support import MAX_RMSE, MIN_HITS, MIN_PULLS
from .physics_constraints import PhysicsConstraints

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Pull types
# ---------------------------------------------------------------------------
class PullType(Enum):
    """Classification of pull types."""

    WOT_SWEEP = "wot_sweep"
    PART_THROTTLE = "part_throttle"
    CRUISE = "cruise"
    TARGETED = "targeted"


class PullMode(Enum):
    """How the dyno should execute this pull."""

    ACCELERATION = "acceleration"  # WOT or partial-throttle accel sweep
    STEADY_STATE = "steady_state"  # RPM hold via eddy brake + throttle targeting MAP


# ---------------------------------------------------------------------------
# Data classes
# ---------------------------------------------------------------------------
@dataclass
class PullRecommendation:
    """A single pull recommendation from the advisor."""

    rpm: float
    map_kpa: float
    gear: int = 3
    pull_number: int = 1
    pull_type: PullType = PullType.TARGETED
    pull_mode: PullMode = PullMode.ACCELERATION
    reason: str = ""
    expected_info_gain: float = 0.0
    remaining_uncertainty: float = 0.0
    throttle_pct: float = 0.0
    alternatives: List["PullRecommendation"] = field(default_factory=list)


@dataclass
class ConvergenceStatus:
    """Convergence status of the current session."""

    converged: bool
    max_uncertainty: float = 0.0
    mean_uncertainty: float = 0.0
    cells_above_threshold: int = 0
    total_cells: int = 0
    estimated_pulls_remaining: Optional[int] = None
    observed_cells: int = 0
    supported_cells: int = 0
    required_cells: int = 0
    supported_required_cells: int = 0
    measured_pulls: int = 0
    minimum_pulls: int = MIN_PULLS
    minimum_hits: int = MIN_HITS
    coverage_ready: bool = False
    simulation_used: bool = False
    blocked_reasons: List[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Main class
# ---------------------------------------------------------------------------
class PullAdvisor:
    """
    Bayesian active learning for dyno test planning.

    Selects the next pull that maximally reduces overall uncertainty,
    respecting physics constraints and operator vetoes.

    Usage:
        advisor = PullAdvisor(surrogate, constraints)
        rec = advisor.suggest_next_pull()
        plan = advisor.suggest_pull_sequence(max_pulls=12)
        status = advisor.check_convergence()
    """

    def __init__(
        self,
        surrogate: VESurrogate,
        constraints: PhysicsConstraints,
    ):
        self.surrogate = surrogate
        self.constraints = constraints
        self.pull_history: List[PullRecommendation] = []
        self._vetoed_points: List[Tuple[float, float, str]] = []

    # ------------------------------------------------------------------
    # Next pull suggestion
    # ------------------------------------------------------------------
    def suggest_next_pull(self) -> Optional[PullRecommendation]:
        """
        Return the recommended next operating point.

        Uses maximum importance-weighted uncertainty acquisition function.
        Respects physics constraints and operator vetoes.
        Penalizes cells that have been hit many times to avoid over-sampling.
        """
        unc_map = self.surrogate.get_uncertainty_map()
        weights = self._importance_weights()
        evidence = self.surrogate.evidence
        # Only adjust acquisition scores. Keep the GP uncertainty in VE units.
        priority = np.where(evidence.supported, unc_map, np.maximum(unc_map, 1.0))
        weighted = priority * weights

        # Apply hit-count penalty to avoid over-sampling the same cells
        hit_penalty = self._get_hit_count_penalty()
        weighted = weighted * hit_penalty

        # Mask out vetoed points and unsafe points
        masked = self._apply_masks(weighted)
        if not np.isfinite(masked).all() or np.max(masked) <= 0:
            return None

        # Find the best candidate
        idx = np.unravel_index(np.argmax(masked), masked.shape)
        rpm = float(self.surrogate.rpm_bins[idx[0]])
        map_kpa = float(self.surrogate.map_bins[idx[1]])

        # Determine pull type
        pull_type = self._classify_pull(rpm, map_kpa)

        # Find alternatives (top 3 excluding the best)
        alternatives = self._find_alternatives(masked, top_n=3)

        pull_number = len(self.pull_history) + 1

        rec = PullRecommendation(
            rpm=rpm,
            map_kpa=map_kpa,
            gear=self._recommend_gear(rpm),
            pull_number=pull_number,
            pull_type=pull_type,
            pull_mode=self._pull_mode_for_type(pull_type),
            reason=self._build_reason(rpm, map_kpa, unc_map, idx),
            expected_info_gain=float(masked[idx]),
            remaining_uncertainty=float(np.mean(unc_map)),
            throttle_pct=self._map_to_throttle(map_kpa),
            alternatives=alternatives,
        )

        return rec

    # ------------------------------------------------------------------
    # Pull sequence (non-adaptive initial plan)
    # ------------------------------------------------------------------
    def suggest_pull_sequence(self, max_pulls: int = 15) -> List[PullRecommendation]:
        """
        Pre-plan a full test sequence (greedy, non-adaptive).

        Starts with WOT sweeps (most critical for power), then fills
        remaining slots with highest-uncertainty part-throttle cells.

        Args:
            max_pulls: Maximum number of pulls in the plan

        Returns:
            Ordered list of PullRecommendation
        """
        sequence: List[PullRecommendation] = []

        # Phase 1: WOT sweep across safe RPM range
        wot_rpms = [
            r
            for r in self.surrogate.rpm_bins
            if r <= self.constraints.maps.max_test_rpm
        ]
        # Select a representative subset if too many
        if len(wot_rpms) > 7:
            step = max(1, len(wot_rpms) // 7)
            wot_rpms = wot_rpms[::step]

        for rpm in wot_rpms:
            if len(sequence) >= max_pulls:
                break
            sequence.append(
                PullRecommendation(
                    rpm=float(rpm),
                    map_kpa=100.0,
                    gear=self._recommend_gear(float(rpm)),
                    pull_number=len(sequence) + 1,
                    pull_type=PullType.WOT_SWEEP,
                    pull_mode=PullMode.ACCELERATION,
                    reason=f"WOT sweep at {rpm:.0f} RPM",
                    throttle_pct=100.0,
                )
            )

        # Phase 2: Fill remaining with highest-uncertainty cells
        remaining = max_pulls - len(sequence)
        if remaining > 0:
            unc_map = self.surrogate.get_uncertainty_map()
            weights = self._importance_weights()
            weighted = unc_map * weights

            # Zero out WOT row cells we already covered
            for rec in sequence:
                r_idx = self._nearest_idx(rec.rpm, self.surrogate.rpm_bins)
                m_idx = self._nearest_idx(rec.map_kpa, self.surrogate.map_bins)
                weighted[r_idx, m_idx] = 0.0

            for _ in range(remaining):
                if np.max(weighted) <= 0:
                    break
                idx = np.unravel_index(np.argmax(weighted), weighted.shape)
                rpm = float(self.surrogate.rpm_bins[idx[0]])
                map_kpa = float(self.surrogate.map_bins[idx[1]])

                # Check safety
                safe, _ = self.constraints.is_safe_to_test(rpm, map_kpa)
                if not safe:
                    weighted[idx] = 0.0
                    continue

                pull_type = self._classify_pull(rpm, map_kpa)
                sequence.append(
                    PullRecommendation(
                        rpm=rpm,
                        map_kpa=map_kpa,
                        gear=self._recommend_gear(rpm),
                        pull_number=len(sequence) + 1,
                        pull_type=pull_type,
                        pull_mode=self._pull_mode_for_type(pull_type),
                        reason=f"High uncertainty at {rpm:.0f}/{map_kpa:.0f}",
                        throttle_pct=self._map_to_throttle(map_kpa),
                    )
                )
                weighted[idx] = 0.0

        return sequence

    # ------------------------------------------------------------------
    # Convergence check
    # ------------------------------------------------------------------
    def check_convergence(self, threshold: float = 1.0) -> ConvergenceStatus:
        """
        Has the map converged?

        Args:
            threshold: Uncertainty threshold for convergence

        Returns:
            ConvergenceStatus with detailed metrics
        """
        if not np.isfinite(threshold) or threshold <= 0:
            raise ValueError("threshold must be positive and finite")
        pred = self.surrogate.predict_full_map()
        unc_map = pred.uncertainty_map
        weighted = unc_map * self._importance_weights()
        evidence = self.surrogate.evidence
        supported = evidence.supported
        required = self._testable_cells()
        total = int(required.sum())
        covered = int(np.count_nonzero(supported & required))
        measured = len(evidence.pulls)
        ready = total > 0 and covered == total and measured >= MIN_PULLS

        valid = np.isfinite(weighted) & (weighted >= 0) & np.isfinite(pred.ve_map)
        above = int(np.count_nonzero(required & (~valid | (weighted >= threshold))))
        # Pruning, templating or smoothing can leave an apparently certain
        # model that disagrees with a cell or hides large within-cell variation.
        disagrees = supported & (
            evidence.rms_error(pred.ve_map) >= min(MAX_RMSE, threshold)
        )
        reasons = []
        if evidence.simulation_used:
            reasons.append(
                "Simulation data present. Start a separate measured session."
            )
        if not total:
            reasons.append("No testable cells on this grid.")
        if measured < MIN_PULLS:
            reasons.append(f"Need at least {MIN_PULLS} distinct recorded pulls.")
        if covered < total:
            reasons.append(
                f"{total - covered} testable cells lack repeat measurements."
            )
        if not self.surrogate.is_fitted or not valid.all():
            reasons.append("No valid fitted map.")
        if above:
            reasons.append(
                f"{above} testable cells exceed or meet the uncertainty limit."
            )
        if np.any(disagrees & required):
            reasons.append(
                "Predictions disagree with logged values or the readings vary too much."
            )

        converged = ready and not reasons
        estimate = None
        if converged:
            estimate = 0
        elif ready and above and len(reasons) == 1:
            estimate = (above + 2) // 3

        return ConvergenceStatus(
            converged=converged,
            max_uncertainty=float(np.max(weighted[required & valid], initial=0.0)),
            mean_uncertainty=float(np.mean(unc_map[valid])) if valid.any() else 0.0,
            cells_above_threshold=above,
            total_cells=unc_map.size,
            estimated_pulls_remaining=estimate,
            observed_cells=int(np.count_nonzero(evidence.hits)),
            supported_cells=int(supported.sum()),
            required_cells=total,
            supported_required_cells=covered,
            measured_pulls=measured,
            coverage_ready=ready,
            simulation_used=evidence.simulation_used,
            blocked_reasons=reasons,
        )

    # ------------------------------------------------------------------
    # Operator veto
    # ------------------------------------------------------------------
    def operator_veto(self, rpm: float, map_kpa: float, reason: str = "") -> None:
        """
        Operator overrides a suggested point as unsafe or impractical.

        The vetoed point will be excluded from future suggestions.
        """
        self._vetoed_points.append((rpm, map_kpa, reason))
        logger.info(
            "Operator vetoed point: RPM=%.0f MAP=%.0f (%s)",
            rpm,
            map_kpa,
            reason or "no reason",
        )

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------
    def _importance_weights(self) -> NDArray[np.float64]:
        """Weight grid cells by calibration importance."""
        n_rpm = len(self.surrogate.rpm_bins)
        n_map = len(self.surrogate.map_bins)
        weights = np.ones((n_rpm, n_map))

        map_bins = np.array(self.surrogate.map_bins)
        rpm_bins = np.array(self.surrogate.rpm_bins)

        # WOT (MAP > 90 kPa): 3x weight
        wot_mask = map_bins > 90
        weights[:, wot_mask] *= 3.0

        # Cruise (MAP 40-70, RPM 2000-3500): 2x weight
        cruise_rpm = (rpm_bins >= 2000) & (rpm_bins <= 3500)
        cruise_map = (map_bins >= 40) & (map_bins <= 70)
        weights[np.ix_(cruise_rpm, cruise_map)] *= 2.0

        return weights

    def _get_hit_count_penalty(self) -> NDArray[np.float64]:
        """
        Calculate penalty factor based on hit counts per cell.

        Returns a penalty array (0.0 to 1.0) where:
        - 1.0 = no penalty (cell hasn't been hit much)
        - < 1.0 = penalty applied (cell has been hit many times)
        - 0.0 = cell has been hit excessively (effectively masked out)

        This prevents over-sampling the same operating points.
        """
        hits = self.surrogate.evidence.hits
        return np.maximum(0.01, np.exp(-hits / 5.0))

    def _testable_cells(self) -> NDArray[np.bool_]:
        # A veto suppresses recommendations. It never grants coverage.
        return np.array(
            [
                [
                    self.constraints.is_safe_to_test(float(r), float(k))[0]
                    for k in self.surrogate.map_bins
                ]
                for r in self.surrogate.rpm_bins
            ],
            dtype=bool,
        )

    def _apply_masks(self, weighted: NDArray[np.float64]) -> NDArray[np.float64]:
        """Mask out vetoed and unsafe points."""
        masked = weighted.copy()

        # Mask vetoed points
        for rpm, map_kpa, _ in self._vetoed_points:
            r_idx = self._nearest_idx(rpm, self.surrogate.rpm_bins)
            m_idx = self._nearest_idx(map_kpa, self.surrogate.map_bins)
            masked[r_idx, m_idx] = 0.0

        masked[~self._testable_cells()] = 0.0

        return masked

    def _find_alternatives(
        self,
        masked: NDArray[np.float64],
        top_n: int = 3,
    ) -> List[PullRecommendation]:
        """Find top-N alternative points (excluding the best)."""
        flat = masked.flatten()
        # Get indices of top values
        top_indices = np.argsort(-flat, kind="stable")[1 : top_n + 1]

        alts: List[PullRecommendation] = []
        for flat_idx in top_indices:
            if flat[flat_idx] <= 0:
                break
            idx = np.unravel_index(flat_idx, masked.shape)
            rpm = float(self.surrogate.rpm_bins[idx[0]])
            map_kpa = float(self.surrogate.map_bins[idx[1]])
            pt = self._classify_pull(rpm, map_kpa)
            alts.append(
                PullRecommendation(
                    rpm=rpm,
                    map_kpa=map_kpa,
                    gear=self._recommend_gear(rpm),
                    pull_type=pt,
                    pull_mode=self._pull_mode_for_type(pt),
                    reason=f"Alternative at {rpm:.0f}/{map_kpa:.0f}",
                    throttle_pct=self._map_to_throttle(map_kpa),
                )
            )

        return alts

    def _classify_pull(self, rpm: float, map_kpa: float) -> PullType:
        """Classify a pull based on its operating point."""
        if map_kpa >= 90:
            return PullType.WOT_SWEEP
        if 40 <= map_kpa <= 70 and 2000 <= rpm <= 3500:
            return PullType.CRUISE
        return PullType.PART_THROTTLE

    @staticmethod
    def _pull_mode_for_type(pull_type: PullType) -> PullMode:
        """Derive execution mode from pull classification.

        WOT sweeps and generic targeted pulls use acceleration (inertia).
        Cruise and part-throttle zones benefit from steady-state mapping
        via eddy-brake RPM hold so the GP gets clean, non-transient data.
        """
        if pull_type in (PullType.CRUISE, PullType.PART_THROTTLE):
            return PullMode.STEADY_STATE
        return PullMode.ACCELERATION

    @staticmethod
    def _recommend_gear(rpm: float) -> int:
        """Recommend a gear based on target RPM."""
        if rpm < 2000:
            return 2
        if rpm < 3000:
            return 3
        if rpm < 4500:
            return 4
        return 5

    @staticmethod
    def _map_to_throttle(map_kpa: float) -> float:
        """Approximate throttle % from MAP."""
        return min(100.0, max(0.0, (map_kpa - 25) / 0.75))

    @staticmethod
    def _nearest_idx(value: float, bins: NDArray[np.float64]) -> int:
        return int(np.argmin(np.abs(bins - value)))

    def _build_reason(
        self,
        rpm: float,
        map_kpa: float,
        unc_map: NDArray[np.float64],
        idx: tuple,
    ) -> str:
        """Build a human-readable reason for the recommendation."""
        zone = self._classify_pull(rpm, map_kpa).value.replace("_", " ")
        if not self.surrogate.evidence.supported[idx]:
            return f"Limited repeat data in {zone} zone at {rpm:.0f} RPM / {map_kpa:.0f} kPa"
        unc = float(unc_map[idx])
        return (
            f"Model uncertainty ({unc:.2f}) in {zone} zone "
            f"at {rpm:.0f} RPM / {map_kpa:.0f} kPa"
        )
