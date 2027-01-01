import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi, describe, it, expect, beforeEach } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/api/v3Session", () => ({
  createSession: vi.fn().mockResolvedValue({
    session_id: "sess-001",
    engine_family: "m8_114",
    estimated_pulls: 6,
    template_match: null,
    seed_source: "default",
    calibration_seed: null,
    seed_warning: "",
    initial_plan: [],
  }),
  getSession: vi.fn().mockResolvedValue({
    session_id: "sess-001",
    state: "in_progress",
    pull_count: 3,
  }),
  ingestPull: vi.fn().mockResolvedValue({ accepted: true }),
  importBaseVE: vi.fn().mockResolvedValue({ ok: true }),
  importCorrections: vi.fn().mockResolvedValue({ ok: true }),
  finalizeSession: vi.fn().mockResolvedValue({ final_ve: [[80]] }),
  suggestNextPull: vi.fn().mockResolvedValue({
    rpm: 2500,
    map_kpa: 70,
    reason: "coverage gap",
  }),
  checkConvergence: vi.fn().mockResolvedValue({
    converged: false,
    confidence: 0.6,
  }),
  operatorVeto: vi.fn().mockResolvedValue({ ok: true }),
  getUncertaintyMap: vi.fn().mockResolvedValue({ zones: [] }),
  getOverlayStatus: vi.fn().mockResolvedValue({ active: false }),
  activateKillSwitch: vi.fn().mockResolvedValue({ killed: true }),
  listTemplates: vi.fn().mockResolvedValue({ templates: [] }),
  simulatePull: vi.fn().mockResolvedValue({ simulated: true }),
  autoSimulate: vi.fn().mockResolvedValue({ pulls: 5 }),
  materializeRun: vi.fn().mockResolvedValue({ run_id: "run-abc" }),
}));

import { getMeasuredCoverage, useV3Session } from "../useV3Session";
import type { ConvergenceStatus, UncertaintyMapResult } from "@/api/v3Session";

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useV3Session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns idle phase when no sessionId", () => {
    const { result } = renderHook(() => useV3Session(), {
      wrapper: createWrapper(),
    });

    expect(result.current.sessionPhase).toBe("idle");
    expect(result.current.isConverged).toBe(false);
    expect(result.current.pullCount).toBe(0);
  });

  it("fetches session status when sessionId provided", async () => {
    const { getSession } = await import("@/api/v3Session");
    const { result } = renderHook(() => useV3Session("sess-001"), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(getSession).toHaveBeenCalledWith("sess-001");
    });

    await waitFor(() => {
      expect(result.current.sessionStatus).toBeDefined();
      expect(result.current.pullCount).toBe(3);
      expect(result.current.sessionPhase).toBe("tuning");
    });
  });

  it("exposes all action functions", () => {
    const { result } = renderHook(() => useV3Session("sess-001"), {
      wrapper: createWrapper(),
    });

    expect(typeof result.current.startSession).toBe("function");
    expect(typeof result.current.submitPull).toBe("function");
    expect(typeof result.current.importVE).toBe("function");
    expect(typeof result.current.finalize).toBe("function");
    expect(typeof result.current.veto).toBe("function");
    expect(typeof result.current.killSwitch).toBe("function");
    expect(typeof result.current.simulate).toBe("function");
    expect(typeof result.current.runAutoSimulate).toBe("function");
    expect(typeof result.current.importSessionCorrections).toBe("function");
    expect(typeof result.current.materializeLatestRun).toBe("function");
    expect(typeof result.current.refreshSessionData).toBe("function");
  });

  it("returns loading states", () => {
    const { result } = renderHook(() => useV3Session("sess-001"), {
      wrapper: createWrapper(),
    });

    expect(result.current.isCreating).toBe(false);
    expect(result.current.isIngesting).toBe(false);
    expect(result.current.isFinalizing).toBe(false);
    expect(result.current.isSimulating).toBe(false);
  });
});

const status: ConvergenceStatus = {
  converged: true, coverage_ready: true, blocked_reasons: [], simulation_used: false,
  total_cells: 3, observed_cells: 2, supported_cells: 2,
  required_cells: 2, supported_required_cells: 2, measured_pulls: 2,
  minimum_hits: 3, minimum_pulls: 2, cells_above_threshold: 0,
  max_uncertainty: 0.1, mean_uncertainty: 0.05, estimated_pulls_remaining: 0,
};
const map: UncertaintyMapResult = {
  rpm_bins: [3000], map_bins: [50, 80, 95], predict_time_ms: 1,
  ve_map: [[82, 86, 90]], uncertainty_map: [[0.05, 0.05, 0.05]],
  confidence_map: [[95, 95, 95]], simulation_used: false,
  hit_count_map: [[0, 3, 5]], supported_mask: [[false, true, true]],
};

describe("V3 measured coverage", () => {
  it("counts support within the required area separately from estimates", () => {
    expect(getMeasuredCoverage(status, map)).toMatchObject({
      observed: 2, total: 3, covered: 2, required: 2, percent: 100, ready: true,
    });
  });

  it("does not promote unsampled or single-pull cells with low uncertainty", () => {
    const partial = getMeasuredCoverage(
      { ...status, supported_cells: 1, supported_required_cells: 1, estimated_pulls_remaining: null },
      { ...map, supported_mask: [[false, false, true]] },
    );
    expect(partial).toMatchObject({ covered: 1, percent: 50, ready: false });
    expect(getMeasuredCoverage({ ...status, measured_pulls: 1 }, map)).toBeNull();
    expect(getMeasuredCoverage({ ...status, coverage_ready: false }, map)?.ready).toBe(false);
    expect(getMeasuredCoverage({ ...status, blocked_reasons: ["Pending"] }, map)?.ready).toBe(false);
  });

  it("rejects old, simulated, inconsistent and malformed evidence", () => {
    for (const flag of [undefined, true]) {
      expect(getMeasuredCoverage({ ...status, simulation_used: flag }, map)).toBeNull();
      expect(getMeasuredCoverage(status, { ...map, simulation_used: flag })).toBeNull();
    }
    expect(getMeasuredCoverage(status, { ...map, hit_count_map: undefined })).toBeNull();
    expect(getMeasuredCoverage(status, { ...map, supported_mask: [[true]] })).toBeNull();
    expect(getMeasuredCoverage(status, { ...map, hit_count_map: [[0, 2, 5]] })).toBeNull();
    expect(getMeasuredCoverage(status, { ...map, ve_map: [[82, 86, NaN]] })).toBeNull();
    expect(getMeasuredCoverage({ ...status, observed_cells: 3 }, map)).toBeNull();
  });

  it("blocks simulated sessions from both finalization and correction runs", async () => {
    const api = await import("@/api/v3Session");
    vi.mocked(api.checkConvergence).mockResolvedValueOnce({ ...status, simulation_used: true });
    vi.mocked(api.getUncertaintyMap).mockResolvedValueOnce(map);
    const { result } = renderHook(() => useV3Session("sess-001"), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.simulationUsed).toBe(true));
    expect(result.current.isConverged).toBe(false);
    expect(result.current.canMaterialize).toBe(false);
    await expect(result.current.finalize({ ve_table_front: map.ve_map })).rejects.toThrow();
    await expect(result.current.materializeLatestRun()).rejects.toThrow();
    expect(api.finalizeSession).not.toHaveBeenCalled();
    expect(api.materializeRun).not.toHaveBeenCalled();
  });
});
