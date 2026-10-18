export interface ProfileProblem { code: string; message: string; row?: number; field?: string; char?: string; limit?: number }
export interface ProfileContract { columns: Record<string, string[]>; max_bytes: number }
export const VERSION: string;
export const FIELD_LIMIT: number;
export const RECORD_LIMIT: number;
export const WHITESPACE_REFUSED: Set<string>;
export const DIGIT_RANGES: [number, number][];
export const STORAGE_LIMITS: Record<string, number>;
export const MESSAGES: Record<string, string>;
export function refusal(code: string, details?: Record<string, unknown>): ProfileProblem;
export function decode(bytes: Uint8Array): string | ProfileProblem | null;
export function csvProblem(bytes: Uint8Array, contract: ProfileContract): ProfileProblem | null;
export function filenameProblem(filename: string): ProfileProblem | null;
export function storageProblem(records: readonly { row: number }[], filename: string): ProfileProblem | null;
export function correctionValueProblem(text: string, row: number, action?: string): ProfileProblem | null;
export function uploadRefusal(bytes: Uint8Array, filename: string, contract: ProfileContract): string | null;
export function canonicalRefusal(bytes: Uint8Array, contract: ProfileContract): string | null;
