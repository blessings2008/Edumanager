export interface FounderSchoolProvisioningInput {
  actorAuthUserId: string;
  requestId: string;
  schoolName: string;
  schoolType: "government" | "private" | "faith_based" | "community" | "international" | "other";
  educationLevels: string[];
  registrationNumber: string;
  schoolPhone: string;
  schoolEmail: string;
  website: string;
  district: string;
  physicalAddress: string;
  academicYearName: string;
  yearStartsOn: string;
  yearEndsOn: string;
  initialClassName: string;
  initialClassLevel: "early_childhood" | "primary" | "secondary";
}

export type FounderSchoolProvisioner = (input: FounderSchoolProvisioningInput) => Promise<unknown>;
