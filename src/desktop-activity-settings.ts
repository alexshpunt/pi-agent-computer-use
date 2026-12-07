export const desktopActivitySettings = [
  ["activity_panel", "Desktop activity list", "Show working and recently ended agents, and whether anyone is using shared input."],
  ["activity_outlines", "Agent window outlines", "Mark the window each agent is working in."],
  ["activity_cursors", "Labelled agent cursors", "Show each agent’s labelled cursor at its last confirmed desktop position while it works."],
] as const;

export type DesktopActivitySetting = typeof desktopActivitySettings[number][0];
