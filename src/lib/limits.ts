export const LIMITS = {
  documentsPerDay: 10,
  assistantMessagesPerDay: 60,
  maxFileBytes: 15 * 1024 * 1024,
} as const;

export function since24h(now = Date.now()) {
  return new Date(now - 24 * 60 * 60 * 1000).toISOString();
}

export function isOverLimit(used: number, limit: number) {
  return used >= limit;
}

export function isFileTooLarge(bytes: number) {
  return bytes > LIMITS.maxFileBytes;
}
