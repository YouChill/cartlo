// Stand-in for lib/auth: tests pick who is signed in.
let currentUserId: string | null = null;

export function signInAs(userId: string | null): void {
  currentUserId = userId;
}

export const getCurrentUserId = async () => currentUserId;
export const agentEmailFor = (familyId: string) => `agent+${familyId}@test`;
export const isReservedEmailDomain = () => false;
export const clearLoginLimits = async () => {};
export const signIn = async () => {};
export const signOut = async () => {};
