/**
 * useV3Session — React Query hook for the v3 Accelerated Calibration session.
 *
 * Provides queries (session status, convergence, uncertainty, next pull, overlay)
 * and mutations (create, ingest pull, finalize, veto, kill switch).
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  createSession,
  getSession,
  ingestPull,
  importBaseVE,
  importCorrections,
  finalizeSession,
  suggestNextPull,
  checkConvergence,
  operatorVeto,
  getUncertaintyMap,
  getOverlayStatus,
  activateKillSwitch,
  listTemplates,
  simulatePull,
  autoSimulate,
  materializeRun,
  type CreateSessionPayload,
  type HardwareConfig,
  type PullData,
  type FinalizeRequest,
  type ImportVERequest,
  type ImportCorrectionsRequest,
  type VetoRequest,
  type SimulatePullRequest,
  type AutoSimulateRequest,
  type AutoSimulateResult,
  type SessionInitResult,
  type SessionStatus,
  type PullResult,
  type FinalResult,
  type PullRecommendation,
  type ConvergenceStatus,
  type UncertaintyMapResult,
  type OverlayStatus,
  type TemplateListResult,
  type MaterializeRunResult,
} from "@/api/v3Session";

// Model confidence and template density cannot substitute for actual samples.
// The two queries can refresh independently. Reject mismatched snapshots.
export function getMeasuredCoverage(
  status?: ConvergenceStatus,
  map?: UncertaintyMapResult,
) {
  if (status?.simulation_used !== false || map?.simulation_used !== false) return null;
  const {
    total_cells: total, observed_cells: observed, supported_cells: supported,
    required_cells: required, supported_required_cells: covered,
    measured_pulls: pulls, minimum_pulls: minPulls, minimum_hits: minHits,
  } = status;
  const count = (v?: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (
    !count(total) || !count(observed) || !count(supported) || !count(required) ||
    !count(covered) || !count(pulls) || !count(minPulls) || !count(minHits) ||
    !required || required > total || covered > required || covered > supported ||
    supported > observed || observed > total || minPulls < 2 || minHits < 3 ||
    (supported > 0 && pulls < minPulls) || (observed > 0 && pulls === 0)
  ) return null;

  const rows = map.rpm_bins?.length;
  const cols = map.map_bins?.length;
  const hits = map.hit_count_map;
  const mask = map.supported_mask;
  if (
    !rows || !cols || rows * cols !== total || !hits || !mask ||
    [hits, mask, map.ve_map, map.uncertainty_map].some(
      grid => !Array.isArray(grid) || grid.length !== rows ||
        grid.some(row => !Array.isArray(row) || row.length !== cols)
    )
  ) return null;
  let seen = 0;
  let backed = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const n = hits[i][j];
      if (!count(n) || typeof mask[i][j] !== "boolean" ||
          (mask[i][j] && n < minHits) || !Number.isFinite(map.ve_map[i][j]) ||
          !Number.isFinite(map.uncertainty_map[i][j])) return null;
      if (n > 0) seen++;
      if (mask[i][j]) backed++;
    }
  }
  if (seen !== observed || backed !== supported || supported - covered > total - required) return null;

  return {
    total, observed, supported, required, covered, pulls, minPulls, minHits,
    // Never round a partially sampled grid up to 100%.
    percent: Math.floor(100 * covered / required),
    ready: status.converged === true && status.coverage_ready === true &&
      covered === required && pulls >= minPulls && status.cells_above_threshold === 0 &&
      Array.isArray(status.blocked_reasons) && status.blocked_reasons.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useV3Session(sessionId?: string) {
  const queryClient = useQueryClient();

  // ---- Queries ----

  const {
    data: sessionStatus,
    isLoading: isLoadingStatus,
    error: statusError,
    refetch: refetchSession,
  } = useQuery({
    queryKey: ["v3", "session", sessionId],
    queryFn: () => getSession(sessionId!),
    enabled: !!sessionId,
    refetchInterval: (query) => {
      // Poll every 2s while in_progress, stop once complete
      const state = query.state.data?.state;
      return state === "in_progress" || state === "ready" ? 2_000 : false;
    },
    staleTime: 1_000,
  });

  const {
    data: convergence,
    isError: convergenceFailed,
    isFetching: checkingConvergence,
    isLoading: isLoadingConvergence,
    refetch: refetchConvergence,
  } = useQuery({
    queryKey: ["v3", "convergence", sessionId, sessionStatus?.pull_count],
    queryFn: () => checkConvergence(sessionId!),
    enabled:
      !!sessionId &&
      (sessionStatus?.state === "in_progress" || sessionStatus?.state === "ready"),
    staleTime: 3_000,
  });

  const {
    data: uncertaintyMap,
    isError: mapFailed,
    isFetching: checkingMap,
    isLoading: isLoadingUncertainty,
    refetch: refetchUncertainty,
  } = useQuery({
    queryKey: ["v3", "uncertainty", sessionId, sessionStatus?.pull_count],
    queryFn: () => getUncertaintyMap(sessionId!),
    enabled: !!sessionId && (sessionStatus?.state === "ready" || sessionStatus?.state === "in_progress"),
    staleTime: 5_000,
  });

  const {
    data: suggestion,
    isError: suggestionFailed,
    isFetching: checkingSuggestion,
    isLoading: isLoadingNextPull,
    refetch: refetchNextPull,
  } = useQuery({
    queryKey: ["v3", "next-pull", sessionId, sessionStatus?.pull_count],
    queryFn: () => suggestNextPull(sessionId!),
    enabled: !!sessionId && (sessionStatus?.state === "ready" || sessionStatus?.state === "in_progress"),
    staleTime: 5_000,
  });

  const {
    data: overlay,
  } = useQuery({
    queryKey: ["v3", "overlay", sessionId],
    queryFn: () => getOverlayStatus(sessionId!),
    enabled: !!sessionId,
    staleTime: 10_000,
  });

  const {
    data: templates,
  } = useQuery({
    queryKey: ["v3", "templates"],
    queryFn: () => listTemplates(),
    staleTime: 30_000,
  });

  // ---- Mutations ----

  const createMutation = useMutation({
    mutationFn: (config: HardwareConfig) => createSession(config),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3"] });
    },
  });

  const ingestMutation = useMutation({
    mutationFn: (data: PullData) => ingestPull(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "session", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "convergence", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "uncertainty", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "next-pull", sessionId] });
    },
  });

  const importVEMutation = useMutation({
    mutationFn: (data: ImportVERequest) => importBaseVE(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "session", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "convergence", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "uncertainty", sessionId] });
    },
  });

  const finalizeMutation = useMutation({
    mutationFn: (data: FinalizeRequest) => {
      if (!isConverged || !sessionId || sessionStatus?.state !== "in_progress") {
        throw new Error("Finalization requires current measured coverage and model checks.");
      }
      return finalizeSession(sessionId, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3"] });
    },
  });

  const vetoMutation = useMutation({
    mutationFn: (data: VetoRequest) => operatorVeto(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "next-pull", sessionId] });
    },
  });

  const killSwitchMutation = useMutation({
    mutationFn: () => activateKillSwitch(sessionId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "overlay", sessionId] });
    },
  });

  const simulateMutation = useMutation({
    mutationFn: (data?: SimulatePullRequest) => simulatePull(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "session", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "convergence", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "uncertainty", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "next-pull", sessionId] });
    },
  });

  const autoSimulateMutation = useMutation({
    mutationFn: (data?: AutoSimulateRequest) => autoSimulate(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "session", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "convergence", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "uncertainty", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "next-pull", sessionId] });
    },
  });

  const importCorrectionsMutation = useMutation({
    mutationFn: (data: ImportCorrectionsRequest) =>
      importCorrections(sessionId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["v3", "session", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "convergence", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "uncertainty", sessionId] });
      queryClient.invalidateQueries({ queryKey: ["v3", "next-pull", sessionId] });
    },
  });

  const materializeRunMutation = useMutation({
    mutationFn: () => {
      if (!sessionId || !canMaterialize) {
        throw new Error("A current, non-simulated session is required for corrections.");
      }
      return materializeRun(sessionId);
    },
  });

  // ---- Wrapped actions ----

  const startSession = useCallback(
    (payload: CreateSessionPayload) => createMutation.mutateAsync(payload),
    [createMutation]
  );

  const submitPull = useCallback(
    (data: PullData) => ingestMutation.mutateAsync(data),
    [ingestMutation]
  );

  const importVE = useCallback(
    (data: ImportVERequest) => importVEMutation.mutateAsync(data),
    [importVEMutation]
  );

  const finalize = useCallback(
    (data: FinalizeRequest) => finalizeMutation.mutateAsync(data),
    [finalizeMutation]
  );

  const veto = useCallback(
    (data: VetoRequest) => vetoMutation.mutateAsync(data),
    [vetoMutation]
  );

  const killSwitch = useCallback(
    () => killSwitchMutation.mutateAsync(),
    [killSwitchMutation]
  );

  const simulate = useCallback(
    (data?: SimulatePullRequest) => simulateMutation.mutateAsync(data),
    [simulateMutation]
  );

  const runAutoSimulate = useCallback(
    (data?: AutoSimulateRequest) => autoSimulateMutation.mutateAsync(data),
    [autoSimulateMutation]
  );

  const importSessionCorrections = useCallback(
    (data: ImportCorrectionsRequest) =>
      importCorrectionsMutation.mutateAsync(data),
    [importCorrectionsMutation]
  );

  const refreshSessionData = useCallback(() => {
    void refetchSession();
    void refetchConvergence();
    void refetchUncertainty();
    void refetchNextPull();
  }, [refetchSession, refetchConvergence, refetchUncertainty, refetchNextPull]);

  const materializeLatestRun = useCallback(
    () => materializeRunMutation.mutateAsync(),
    [materializeRunMutation]
  );

  // ---- Derived state ----

  const sessionPhase = useMemo<"idle" | "ready" | "tuning" | "complete">(() => {
    if (!sessionId) return "idle";
    // If we have a created session id but status has not loaded yet,
    // keep coach out of idle so UI can transition immediately.
    if (!sessionStatus) return "ready";
    switch (sessionStatus.state) {
      case "ready": return "ready";
      case "in_progress": return "tuning";
      case "complete": return "complete";
      default: return "idle";
    }
  }, [sessionId, sessionStatus]);

  const simulationUsed = convergence?.simulation_used === true ||
    uncertaintyMap?.simulation_used === true;
  const refreshing = !sessionId || sessionStatus?.session_id !== sessionId ||
    !!statusError || convergenceFailed || mapFailed || checkingConvergence || checkingMap ||
    simulateMutation.isPending || autoSimulateMutation.isPending ||
    ingestMutation.isPending || importVEMutation.isPending || importCorrectionsMutation.isPending;
  const canMaterialize = !refreshing && sessionStatus?.state !== "complete" &&
    convergence?.simulation_used === false && uncertaintyMap?.simulation_used === false;
  const coverage = useMemo(
    () => refreshing ? null : getMeasuredCoverage(convergence, uncertaintyMap),
    [refreshing, convergence, uncertaintyMap]
  );
  const isConverged = coverage?.ready === true;
  const nextPull = !refreshing && !checkingSuggestion && !suggestionFailed &&
    !isConverged && sessionStatus?.state !== "complete" && suggestion &&
    Number.isFinite(suggestion.rpm) && Number.isFinite(suggestion.map_kpa) &&
    Number.isFinite(suggestion.throttle_pct) && Array.isArray(suggestion.alternatives)
    ? suggestion : null;

  const pullCount = useMemo(
    () => sessionStatus?.pull_count ?? 0,
    [sessionStatus]
  );

  // ---- Return ----

  return {
    // Data
    sessionStatus,
    convergence,
    uncertaintyMap,
    nextPull,
    overlay,
    templates,

    // Derived
    sessionPhase,
    isConverged,
    coverage,
    simulationUsed,
    canMaterialize,
    pullCount,

    // Loading
    isLoadingStatus,
    isLoadingConvergence,
    isLoadingUncertainty,
    isLoadingNextPull,
    isCreating: createMutation.isPending,
    isIngesting: ingestMutation.isPending,
    isImportingVE: importVEMutation.isPending,
    isImportingCorrections: importCorrectionsMutation.isPending,
    isFinalizing: finalizeMutation.isPending,
    isSimulating: simulateMutation.isPending,
    isAutoSimulating: autoSimulateMutation.isPending,
    isMaterializingRun: materializeRunMutation.isPending,

    // Errors
    statusError,
    createError: createMutation.error,
    ingestError: ingestMutation.error,

    // Results (for init data after create)
    initResult: createMutation.data as SessionInitResult | undefined,
    materializeResult: materializeRunMutation.data as MaterializeRunResult | undefined,

    // Actions
    startSession,
    submitPull,
    importVE,
    finalize,
    veto,
    killSwitch,
    simulate,
    runAutoSimulate,
    importSessionCorrections,
    materializeLatestRun,
    refreshSessionData,
  };
}
