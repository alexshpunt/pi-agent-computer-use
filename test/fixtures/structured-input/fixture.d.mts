export type ScenarioId = "native-form" | "browser-form" | "custom-control" | "canvas-gesture";
export type NativeScenarioId = Exclude<ScenarioId, "browser-form">;
export type Scenario = { surface: "winforms-sandbox" | "edge-temporary-profile"; task: string; starting: string };
export const scenarios: Readonly<Record<ScenarioId, Scenario>>;

export function newRun(): string;
export function titleFor(id: ScenarioId, run: string): string;
export function nativeLaunch(id: NativeScenarioId, run: string, script: string, journal: string):
  { path: string; args: string[]; title: string };
export function verify(id: ScenarioId, run: string, journal: string): Promise<{
  scenario: ScenarioId; run: string; passed: boolean;
  reason: "no_app_state" | "app_state_incomplete" | "app_state_mismatch" | "goal_met" | "goal_not_met";
  state?: Record<string, unknown>;
}>;
export function serveBrowser(run: string, journal: string): Promise<{ title: string; url: string; close(): Promise<void> }>;
