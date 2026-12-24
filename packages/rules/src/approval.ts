import { RulesError } from "./errors.js";

export interface ApprovalActorOptions {
  /** Defaults to `"user"` for direct service calls; HTTP routes always pass the real actor type. */
  actorType?: string;
}

export function assertHumanApprovalActor(options?: ApprovalActorOptions): void {
  const actorType = options?.actorType ?? "user";
  if (actorType !== "user") {
    throw new RulesError(
      403,
      "human_approval_required",
      "Release approvals require a human user",
    );
  }
}
