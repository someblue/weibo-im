import { InvalidParamsError } from "./errors";

export function parseStringId(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidParamsError(`${fieldName} is required`);
  }
  const trimmedValue = value.trim();
  if (!/^[1-9]\d{0,31}$/.test(trimmedValue)) {
    throw new InvalidParamsError(`${fieldName} must be a valid numeric identifier string`);
  }
  return trimmedValue;
}

export function parseBooleanParam(value: unknown, fieldName: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new InvalidParamsError(`${fieldName} must be a boolean`);
}

export function parsePaginationCount(
  value: unknown,
  defaultCount: number = 20,
  maxCount: number = 100
): number {
  if (value === null || value === undefined || value === "") {
    return defaultCount;
  }
  if (typeof value === "string" && !/^\d+$/.test(value)) {
    throw new InvalidParamsError("count must be a decimal integer");
  }
  const parsedNumber = Number(value);
  if (!Number.isInteger(parsedNumber) || parsedNumber < 1 || parsedNumber > maxCount) {
    throw new InvalidParamsError(`count must be an integer between 1 and ${maxCount}`);
  }
  return parsedNumber;
}

export function parseMaxMid(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "0";
  }
  if (typeof value === "string") {
    const trimmedValue = value.trim();
    if (/^\d{1,32}$/.test(trimmedValue)) {
      return trimmedValue;
    }
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  throw new InvalidParamsError("maxMid must be a numeric string");
}

export function parseSinceTime(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return 0;
  }
  const parsedNumber = Number(value);
  if (!Number.isFinite(parsedNumber) || parsedNumber < 0) {
    throw new InvalidParamsError("sinceTime must be a non-negative number");
  }
  return Math.floor(parsedNumber);
}

export function buildConversationKey(
  id: string,
  isGroup: boolean
): `group:${string}` | `dm:${string}` {
  return isGroup ? `group:${id}` : `dm:${id}`;
}
