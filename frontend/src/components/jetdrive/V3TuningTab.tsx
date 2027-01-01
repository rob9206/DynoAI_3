/**
 * V3TuningTab — Accelerated Calibration session UI
 *
 * Self-contained tab that plugs into JetDriveAutoTunePage.
 * Sections: Setup, Session Dashboard, Next-Pull Advisor, Uncertainty
 * Heatmap, Pull History, Overlay Status.
 */

import { useState, useCallback, useMemo } from "react";
import {
  Zap, Target, BarChart3, ShieldCheck, Play, FastForward,
  ChevronRight, AlertTriangle, CheckCircle2, XCircle, Check, FileUp
} from "lucide-react";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import {
  Card, CardContent, CardHeader, CardTitle, CardDescription,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

import { useV3Session } from "@/hooks/useV3Session";
import type {
  CreateSessionPayload,
  HardwareConfig,
  PullRecommendation,
  TemplateListResult,
} from "@/api/v3Session";
import { TuneImport, type TuneImportResult } from "./TuneImport";
import { CalibrationLibraryPanel } from "./CalibrationLibraryPanel";
import type { EnginePreset } from "@/utils/enginePresets";

// ---------------------------------------------------------------------------
// Engine family options
// ---------------------------------------------------------------------------
const ENGINE_FAMILIES = [
  { value: "m8_107", label: "M8 107 (Air-Cooled)" },
  { value: "m8_114", label: "M8 114 (Air-Cooled)" },
  { value: "m8_117", label: "M8 117 (Air-Cooled)" },
  { value: "m8_131", label: "M8 131 (Oil-Cooled)" },
  { value: "tc_88", label: "TC 88 (Air-Cooled)" },
  { value: "tc_96", label: "TC 96 (Air-Cooled)" },
  { value: "tc_103", label: "TC 103 (Air-Cooled)" },
  { value: "tc_110", label: "TC 110 (Air-Cooled)" },
  { value: "revmax_1250", label: "RevMax 1250 (Liquid)" },
  { value: "evo_1200", label: "Evo 1200 (Air-Cooled)" },
] as const;

const CAM_OPTIONS = [
  "stock", "s&s_475", "s&s_510", "s&s_585",
  "feuling_574", "wood_tw777", "other",
];

const EXHAUST_OPTIONS = [
  "stock", "slip_on", "2into1", "open",
];

const AIR_CLEANER_OPTIONS = [
  "stock", "high_flow", "velocity_stack", "other",
];

// ---------------------------------------------------------------------------
// Types for sub-components (for use by UnifiedTuningTab)
// ---------------------------------------------------------------------------
export type V3SessionHook = ReturnType<typeof useV3Session>;

export interface V3SetupSectionProps {
  config: HardwareConfig;
  setConfig: React.Dispatch<React.SetStateAction<HardwareConfig>>;
  localImportedTune: TuneImportResult | null;
  setLocalImportedTune: React.Dispatch<React.SetStateAction<TuneImportResult | null>>;
  importedTune: TuneImportResult | null;
  currentPreset: EnginePreset;
  onStartSession: () => Promise<void>;
  isCreating: boolean;
  templates: TemplateListResult | undefined;
}

export interface V3ActiveSessionProps {
  sessionId: string | undefined;
  v3: V3SessionHook;
  simMode: "quick" | "realistic";
  setSimMode: (v: "quick" | "realistic") => void;
  onVeto: (rec: PullRecommendation) => void;
  onSimulatePull: () => Promise<void>;
  onAutoSimulate: () => Promise<void>;
  onFinalize: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Exported sub-components for UnifiedTuningTab
// ---------------------------------------------------------------------------

export function V3SetupSection({
  config,
  setConfig,
  localImportedTune,
  setLocalImportedTune,
  importedTune,
  currentPreset,
  onStartSession,
  isCreating,
  templates,
}: V3SetupSectionProps) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-amber-500" />
            Accelerated Calibration — Setup
          </CardTitle>
          <CardDescription>
            Enter the bike&apos;s hardware configuration to start an intelligent
            tuning session. The system will find the best template match and
            generate a test plan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Engine Family</Label>
              <Select
                value={config.engine_family}
                onValueChange={(v) =>
                  setConfig((c) => ({
                    ...c,
                    engine_family: v,
                    displacement_ci: parseInt(v.split("_")[1]) || 114,
                  }))
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ENGINE_FAMILIES.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Displacement (ci)</Label>
              <Input
                type="number"
                value={config.displacement_ci}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, displacement_ci: Number(e.target.value) }))
                }
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Cam Spec</Label>
              <Select
                value={config.cam_spec ?? "stock"}
                onValueChange={(v) => setConfig((c) => ({ ...c, cam_spec: v }))}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CAM_OPTIONS.map((o) => (
                    <SelectItem key={o} value={o}>{o}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Exhaust Type</Label>
              <Select
                value={config.exhaust_type ?? "stock"}
                onValueChange={(v) => setConfig((c) => ({ ...c, exhaust_type: v }))}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EXHAUST_OPTIONS.map((o) => (
                    <SelectItem key={o} value={o}>{o}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label>Air Cleaner</Label>
            <Select
              value={config.air_cleaner ?? "stock"}
              onValueChange={(v) => setConfig((c) => ({ ...c, air_cleaner: v }))}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {AIR_CLEANER_OPTIONS.map((o) => (
                  <SelectItem key={o} value={o}>{o}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <CalibrationLibraryPanel config={config} />
          <Button
            onClick={onStartSession}
            disabled={isCreating}
            className="w-full"
            size="lg"
          >
            {isCreating ? "Initializing..." : (
              <>
                <Play className="h-4 w-4 mr-2" />
                Start Accelerated Session
              </>
            )}
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileUp className="h-5 w-5 text-purple-500" />
            Import Base Tune (Optional)
          </CardTitle>
          <CardDescription>
            Upload a Power Vision .pvv file to seed the uncertainty map with your base VE values.
            If not provided, the session will start from template or default priors.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TuneImport
            onImport={setLocalImportedTune}
            currentPreset={currentPreset}
            compact={true}
          />
          {localImportedTune && (
            <div className="mt-3 p-3 bg-green-900/20 rounded-lg text-sm flex items-center gap-2">
              <Check className="h-4 w-4 text-green-400" />
              <div>
                <div className="font-medium text-green-300">
                  Imported: {localImportedTune.sourceName}
                </div>
                <div className="text-xs text-zinc-400">
                  Grid: {localImportedTune.rpmBins.length}×{localImportedTune.mapBins.length} cells
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      {templates && (
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-muted-foreground">
              Template Library: <span className="font-medium text-foreground">{templates.total_templates}</span> templates available
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function V3ActiveSession({
  sessionId,
  v3,
  simMode,
  setSimMode,
  onVeto,
  onSimulatePull,
  onAutoSimulate,
  onFinalize,
}: V3ActiveSessionProps) {
  const { coverage, simulationUsed } = v3;
  const estimate = v3.convergence?.estimated_pulls_remaining;
  const reasons = v3.convergence?.blocked_reasons;
  const archived = v3.sessionPhase === "complete";

  const uncertaintyMapCard = useMemo(() => {
    const um = v3.uncertaintyMap;
    if (!um?.rpm_bins?.length || !um.map_bins?.length) return null;
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-purple-500" />
            VE estimates by RPM and load
            <span className="text-xs font-normal text-muted-foreground ml-auto">
              {Number.isFinite(um.predict_time_ms) && `${um.predict_time_ms.toFixed(0)} ms`}
            </span>
          </CardTitle>
          <CardDescription>
            Values show predicted VE (%). Cell markings show sample support. Hover for hit counts and model uncertainty.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className="text-left p-1 text-muted-foreground">RPM\MAP</th>
                  {um.map_bins.map((m) => (
                    <th key={m} className="p-1 text-center text-muted-foreground">{m}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {um.rpm_bins.map((rpm, ri) => (
                  <tr key={rpm}>
                    <td className="p-1 font-medium text-muted-foreground">{rpm}</td>
                    {um.map_bins.map((load, ci) => {
                      const ve = um.ve_map?.[ri]?.[ci];
                      const unc = um.uncertainty_map?.[ri]?.[ci];
                      const hits = coverage ? um.hit_count_map?.[ri]?.[ci] : undefined;
                      const error = um.logged_rmse_map?.[ri]?.[ci];
                      const hasError = typeof error === "number" && Number.isFinite(error);
                      const [symbol, label, bg] =
                        hits === undefined ? ["?", simulationUsed ? "Simulation" : "Support unknown", "bg-zinc-700/30"] :
                        hits === 0 ? ["–", "Unsampled", "bg-zinc-700/30"] :
                        hasError && error >= 1 ? ["!", "Check logged differences", "bg-amber-800/50"] :
                        um.supported_mask?.[ri]?.[ci] === true ? ["✓", "Supported", "bg-teal-800/50"] :
                        ["·", "Insufficient samples", "bg-amber-800/50"];
                      const details = [
                        `${rpm} RPM at ${load} kPa`, label, `Hits: ${hits ?? "unknown"}`,
                        `Predicted VE: ${Number.isFinite(ve) ? ve.toFixed(1) : "—"}%`,
                        `Uncertainty: ${Number.isFinite(unc) ? unc.toFixed(2) : "—"}`,
                        ...(hits && hasError ? [`RMS difference from logged VE: ${error.toFixed(2)} points`] : []),
                      ].join(" | ");
                      return (
                        <td
                          key={ci}
                          className={cn("p-1 text-center rounded-sm whitespace-nowrap", bg)}
                          title={details}
                          aria-label={details}
                        >
                          {Number.isFinite(ve) ? ve.toFixed(0) : "—"} {symbol}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-3 mt-3 text-xs text-muted-foreground">
            {coverage ? (
              <>
                <span>– Unsampled</span>
                <span>· Insufficient samples</span>
                <span>✓ Repeat samples</span>
                <span>! RMS difference of 1 VE point or more</span>
              </>
            ) : <span>? {simulationUsed ? "Simulation data" : "Sample support unavailable"}</span>}
          </div>
        </CardContent>
      </Card>
    );
  }, [v3.uncertaintyMap, coverage, simulationUsed]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Zap className="h-5 w-5 text-amber-500" />
          <div>
            <h3 className="font-semibold">
              Session {sessionId?.slice(0, 8)}
            </h3>
            <p className="text-xs text-muted-foreground">
              {v3.sessionStatus?.engine_family} — {v3.pullCount} pulls{archived && " — archived"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">
            {simulationUsed ? "Simulation" : v3.isConverged ? "Model checks met" : "Model unverified"}
          </Badge>
          {v3.initResult?.template_match && (
            <Badge variant="outline">
              Template similarity {(v3.initResult.template_match.similarity_score * 100).toFixed(0)}%
            </Badge>
          )}
          {v3.initResult?.seed_source === "calibration_library" && (
            <Badge variant="secondary">
              Library Seed ({v3.initResult.calibration_seed?.match_count ?? 0})
            </Badge>
          )}
          {v3.initResult?.seed_source === "user_import" && (
            <Badge variant="secondary">Imported Tune Seed</Badge>
          )}
          {v3.initResult?.seed_source === "default" && (
            <Badge variant="secondary">Default Prior</Badge>
          )}
        </div>
      </div>
      {v3.initResult?.seed_warning && (
        <Card className="border-amber-700/70">
          <CardContent className="pt-4">
            <p className="text-xs text-amber-300 flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5" />
              {v3.initResult.seed_warning}
            </p>
          </CardContent>
        </Card>
      )}
      {v3.initResult?.seed_source === "calibration_library" &&
        v3.initResult.calibration_seed && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Calibration Seed Provenance</CardTitle>
              <CardDescription>
                Session seed came from matched calibration-library entries.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Match threshold:{" "}
                {(v3.initResult.calibration_seed.min_similarity * 100).toFixed(0)}% •
                Required matches: {v3.initResult.calibration_seed.min_matches} •
                Used matches: {v3.initResult.calibration_seed.match_count}
              </p>
              <div className="space-y-1">
                {v3.initResult.calibration_seed.matches.slice(0, 5).map((match) => (
                  <div
                    key={match.calibration_id}
                    className="flex items-center justify-between text-xs border rounded px-2 py-1"
                  >
                    <span className="truncate">{match.source_file_name || match.calibration_id}</span>
                    <span className="text-muted-foreground">
                      {(match.similarity_score * 100).toFixed(0)}%
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      <Card>
        <CardContent className="pt-6">
          {coverage ? (
            <>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-medium">Required cells with sample support</span>
                <span className="text-sm text-muted-foreground">
                  {coverage.covered} / {coverage.required} ({coverage.percent}%)
                </span>
              </div>
              <Progress value={coverage.percent} aria-label="Required cell support" className="h-2" />
              <p className="text-xs text-muted-foreground mt-2">
                {coverage.pulls} measured pulls • {coverage.observed} of {coverage.total} cells sampled • {coverage.supported} supported.
                {" "}Each supported cell needs at least {coverage.minHits} hits across {coverage.minPulls} separate pulls.
              </p>
              <p className="text-xs text-muted-foreground mt-2">
                Only cells within the model’s test limits count toward required coverage. Independent verification is still needed.
                {!v3.isConverged && !archived && typeof estimate === "number" && Number.isFinite(estimate) && estimate > 0 &&
                  ` Estimated additional pulls: ${estimate}.`}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {simulationUsed
                ? "This session includes simulated data. Start a separate session for measured results."
                : "Consistent measurement data is unavailable. Model checks are unverified."}
            </p>
          )}
          {!simulationUsed && !v3.isConverged && Array.isArray(reasons) && reasons.length > 0 && (
            <ul className="mt-2 list-disc pl-4 text-xs text-amber-400">
              {reasons.map((reason, i) => <li key={i}>{reason}</li>)}
            </ul>
          )}
        </CardContent>
      </Card>
      {v3.nextPull && (v3.sessionPhase === "ready" || v3.sessionPhase === "tuning") && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Target className="h-4 w-4 text-blue-500" />
              Suggested target for operator review
            </CardTitle>
            {!simulationUsed && (
              <CardDescription>
                Simulating a pull makes this session ineligible for saving a measured template.
              </CardDescription>
            )}
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between">
              <div className="space-y-1 flex-1">
                <div className="flex items-center gap-4">
                  <div>
                    <span className="text-2xl font-bold">{v3.nextPull.rpm.toFixed(0)}</span>
                    <span className="text-sm text-muted-foreground ml-1">RPM</span>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  <div>
                    <span className="text-2xl font-bold">{v3.nextPull.map_kpa.toFixed(0)}</span>
                    <span className="text-sm text-muted-foreground ml-1">kPa</span>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  <div>
                    <span className="text-2xl font-bold">{v3.nextPull.throttle_pct.toFixed(0)}%</span>
                    <span className="text-sm text-muted-foreground ml-1">throttle</span>
                  </div>
                  <Badge variant="outline">Gear {v3.nextPull.gear}</Badge>
                  {v3.nextPull.pull_mode === "steady_state" ? (
                    <Badge variant="outline" className="border-blue-500/40 text-blue-400">
                      Steady-State
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="border-orange-500/40 text-orange-400">
                      Accel Pull
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{v3.nextPull.reason}</p>
              </div>
              <div className="flex flex-col gap-2 items-end">
                <div className="flex gap-2">
                  <Select value={simMode} onValueChange={(v) => setSimMode(v as "quick" | "realistic")}>
                    <SelectTrigger className="w-[120px] h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="quick">Quick</SelectItem>
                      <SelectItem value="realistic">Realistic</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    onClick={onSimulatePull}
                    disabled={v3.isSimulating || v3.isAutoSimulating}
                    size="sm"
                  >
                    <Play className="h-4 w-4 mr-1" />
                    {v3.isSimulating ? "Running..." : "Simulate Pull"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onVeto(v3.nextPull!)}
                  >
                    <XCircle className="h-4 w-4 mr-1" /> Veto
                  </Button>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onAutoSimulate}
                  disabled={v3.isSimulating || v3.isAutoSimulating}
                  className="w-full"
                >
                  <FastForward className="h-4 w-4 mr-1" />
                  {v3.isAutoSimulating ? "Auto-Running..." : "Run Simulation Series"}
                </Button>
              </div>
            </div>
            {v3.nextPull.alternatives.length > 0 && (
              <div className="mt-3 pt-3 border-t">
                <p className="text-xs text-muted-foreground mb-2">Alternatives:</p>
                <div className="flex gap-2">
                  {v3.nextPull.alternatives.map((alt, i) => (
                    <Badge key={i} variant="secondary" className="text-xs">
                      {alt.rpm.toFixed(0)} / {alt.map_kpa.toFixed(0)} kPa
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {uncertaintyMapCard}
      {v3.overlay && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-green-500" />
              Safety Envelope
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground">Max Fuel Correction</p>
                <p className="font-medium">&plusmn;{v3.overlay.max_fuel_correction_pct.toFixed(1)}%</p>
              </div>
              <div>
                <p className="text-muted-foreground">Max Timing Offset</p>
                <p className="font-medium">&plusmn;{v3.overlay.max_timing_correction_deg.toFixed(1)}&deg;</p>
              </div>
              <div>
                <p className="text-muted-foreground">ECT Enrichment Trigger</p>
                <p className="font-medium">{v3.overlay.ect_enrichment_trigger_f.toFixed(0)}&deg;F</p>
              </div>
            </div>
            <div className="mt-4">
              <Button
                variant="destructive"
                size="sm"
                onClick={() => {
                  v3.killSwitch();
                  toast.warning("Kill switch activated");
                }}
              >
                <AlertTriangle className="h-4 w-4 mr-1" />
                Kill Switch
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {v3.isConverged && !archived && (
        <Card className="border-green-800">
          <CardContent className="pt-6">
            <div className="text-center space-y-3">
              <CheckCircle2 className="h-6 w-6 text-green-500 mx-auto" />
              <h4 className="font-semibold">Model checks met</h4>
              <p className="text-sm text-muted-foreground">
                Review the estimates against independent test data before saving a template.
              </p>
              <Button
                onClick={onFinalize}
                disabled={v3.isFinalizing || !v3.uncertaintyMap}
                className="w-full"
                variant="default"
              >
                {v3.isFinalizing ? "Saving..." : "Finalize & Save Template"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {archived && (
        <p className="text-sm text-muted-foreground">
          Session closed. Check the recorded results before reusing any estimates.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component (convenience wrapper)
// ---------------------------------------------------------------------------
export interface V3TuningTabProps {
  /** When set, session can be seeded with this tune so the Uncertainty Map shows it. */
  importedTune?: TuneImportResult | null;
}

function mapEngineFamilyToPreset(engineFamily: string): EnginePreset {
  if (engineFamily === "tc_110") return "harley_tc_110";
  if (engineFamily.startsWith("tc_")) return "harley_tc";
  if (engineFamily.startsWith("m8_")) return "harley_m8";
  if (engineFamily === "revmax_1250") return "harley_revmax_1250";
  if (engineFamily === "revmax_975") return "harley_revmax_975";
  return "harley_m8";
}

export function V3TuningTab({ importedTune = null }: V3TuningTabProps) {
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [localImportedTune, setLocalImportedTune] = useState<TuneImportResult | null>(
    importedTune ?? null
  );
  const [config, setConfig] = useState<HardwareConfig>({
    engine_family: "m8_114",
    displacement_ci: 114,
    cam_spec: "stock",
    exhaust_type: "stock",
    air_cleaner: "stock",
  });
  const [simMode, setSimMode] = useState<"quick" | "realistic">("realistic");

  const v3 = useV3Session(sessionId);
  const currentPreset = useMemo<EnginePreset>(
    () => mapEngineFamilyToPreset(config.engine_family),
    [config.engine_family]
  );

  // ---- Handlers ----
  const handleStartSession = useCallback(async () => {
    try {
      const payload: CreateSessionPayload = { ...config };
      const tuneToUse = localImportedTune ?? importedTune;
      
      if (tuneToUse?.veFront?.values?.length) {
        payload.initial_ve_table = tuneToUse.veFront.values;
        // Use deduplicated bins (fixes "strictly ascending" scipy error)
        payload.rpm_bins = tuneToUse.rpmBins;
        payload.map_bins = tuneToUse.mapBins;
      }
      
      const result = await v3.startSession(payload);
      setSessionId(result.session_id);
      const seedLabel =
        result.seed_source === "user_import"
          ? "Seeded from imported tune"
          : result.seed_source === "calibration_library"
          ? `Seeded from calibration library (${result.calibration_seed?.match_count ?? 0} matches)`
          : result.seed_source === "template"
          ? `Seeded from template (${(
              (result.template_match?.similarity_score ?? 0) * 100
            ).toFixed(0)}%)`
          : "Started from default prior";
      toast.success(`Session started: ${result.engine_family} — ${seedLabel}`);
    } catch (err) {
      toast.error("Failed to start session");
    }
  }, [config, localImportedTune, importedTune, v3]);

  const handleVeto = useCallback(
    (rec: PullRecommendation) => {
      v3.veto({ rpm: rec.rpm, map_kpa: rec.map_kpa, reason: "Operator override" });
      toast.info(`Vetoed: ${rec.rpm} RPM / ${rec.map_kpa} kPa`);
    },
    [v3]
  );

  const handleSimulatePull = useCallback(async () => {
    try {
      const result = await v3.simulate({ mode: simMode });
      const base = `Simulated pull #${result.pull_number}: ${result.observations_added} obs at ${result.target_rpm.toFixed(0)} RPM / ${result.target_map_kpa.toFixed(0)} kPa`;
      if (result.afr_metrics) {
        const m = result.afr_metrics;
        toast.success(
          `${base} — ${m.zones_corrected} zones corrected (max VE ${m.max_ve_correction_pct.toFixed(1)}%, AFR err ${m.mean_afr_error.toFixed(2)})`
        );
      } else {
        toast.success(base);
      }
    } catch (err) {
      toast.error("Failed to simulate pull");
    }
  }, [v3, simMode]);

  const handleAutoSimulate = useCallback(async () => {
    try {
      toast.info("Running a simulation series...");
      const result = await v3.runAutoSimulate({ mode: simMode, max_pulls: 25 });
      toast.info(`Simulation stopped after ${result.pulls_completed} pulls. No measurements added.`);
    } catch (err) {
      toast.error("Auto-simulation failed");
    }
  }, [v3, simMode]);

  const handleFinalize = useCallback(async () => {
    if (!v3.isConverged || !v3.uncertaintyMap?.ve_map) {
      toast.error("Measured coverage and model checks are required to save a template.");
      return;
    }
    try {
      const result = await v3.finalize({
        ve_table_front: v3.uncertaintyMap.ve_map,
        operator: "user",
      });
      toast.success(`Template ${result.template_id} saved.`);
    } catch (err) {
      toast.error("Failed to finalize session");
    }
  }, [v3]);

  // ---- Render: Idle / Setup ----
  if (v3.sessionPhase === "idle") {
    return (
      <V3SetupSection
        config={config}
        setConfig={setConfig}
        localImportedTune={localImportedTune}
        setLocalImportedTune={setLocalImportedTune}
        importedTune={importedTune ?? null}
        currentPreset={currentPreset}
        onStartSession={handleStartSession}
        isCreating={v3.isCreating}
        templates={v3.templates}
      />
    );
  }

  // ---- Render: Active session ----
  return (
    <V3ActiveSession
      sessionId={sessionId}
      v3={v3}
      simMode={simMode}
      setSimMode={setSimMode}
      onVeto={handleVeto}
      onSimulatePull={handleSimulatePull}
      onAutoSimulate={handleAutoSimulate}
      onFinalize={handleFinalize}
    />
  );
}
