export const agentPrimaryCategories = [
  "chat",
  "research",
  "documents",
  "slides",
  "spreadsheets",
  "images",
  "design",
  "3d",
  "videos",
  "audio",
  "music",
  "websites",
  "apps",
  "games",
] as const;
export const agentModelPolicies = ["fixed", "any", "none"] as const;
export type AgentPrimaryCategory = (typeof agentPrimaryCategories)[number];
export type AgentModelPolicy = (typeof agentModelPolicies)[number];
export const pickerMarks = ["new", "hot"] as const;
export type PickerMark = (typeof pickerMarks)[number];
export type ChatModelModality = "text" | "image" | "file" | "video" | "audio";
export type ChatModelReasoningEffort = {
  levels: string[];
  default: string;
};
