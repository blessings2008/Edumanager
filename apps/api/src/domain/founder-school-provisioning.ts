export interface FounderSchoolProvisioningInput {
  actorAuthUserId: string;
  requestId: string;
  schoolName: string;
  schoolType: "government" | "private" | "faith_based" | "community" | "international" | "other";
}

export type FounderSchoolProvisioner = (input: FounderSchoolProvisioningInput) => Promise<unknown>;
