export const SESSION_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type SessionEffort = (typeof SESSION_EFFORTS)[number];

export interface SessionLaunchOverrides {
  model?: string;
  effort?: SessionEffort;
}

export function parseLaunchOverrides(model: unknown, effort: unknown): SessionLaunchOverrides {
  const trimmedModel = typeof model === "string" ? model.trim() : undefined;
  if (model !== undefined && (!trimmedModel || trimmedModel.includes("\0")))
    throw new Error("model must be a nonempty string without NUL characters");
  const parsedEffort = SESSION_EFFORTS.find((level) => level === effort);
  if (effort !== undefined && parsedEffort === undefined)
    throw new Error(`effort must be one of: ${SESSION_EFFORTS.join(", ")}`);
  return {
    ...(trimmedModel === undefined ? {} : { model: trimmedModel }),
    ...(parsedEffort === undefined ? {} : { effort: parsedEffort }),
  };
}
