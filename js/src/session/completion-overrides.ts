import z from 'zod';

export const reasoningEfforts = ['low', 'medium', 'high'] as const;

export const CompletionOverrides = z.object({
  reasoningEffort: z.enum(reasoningEfforts).optional(),
  maxOutputTokens: z.int().positive().optional(),
});
export type CompletionOverrides = z.infer<typeof CompletionOverrides>;
