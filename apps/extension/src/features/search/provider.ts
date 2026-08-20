import { z } from "zod";

export const SearchDomainSchema = z.enum([
  "general",
  "resource",
  "social_media",
  "finance",
  "academic",
  "legal",
  "health",
  "business",
  "security",
  "ip",
  "code",
  "energy",
  "environment",
  "agriculture",
  "travel",
  "film",
  "gaming",
]);

const SubDomainParamsSchema = z.record(z.string(), z.unknown());

export const SearchQuerySchema = z
  .object({
    query: z.string().trim().min(1),
    domain: SearchDomainSchema.optional(),
    subDomain: z.string().min(1).optional(),
    subDomainParams: SubDomainParamsSchema.optional(),
    maxResults: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((query, context) => {
    if (query.domain !== undefined && query.subDomain === undefined) {
      context.addIssue({
        code: "custom",
        path: ["subDomain"],
        message: "Vertical search requires a sub-domain",
      });
    }
    if (query.subDomain !== undefined && query.domain === undefined) {
      context.addIssue({
        code: "custom",
        path: ["domain"],
        message: "A search sub-domain requires its domain",
      });
    }
  });

export const BatchSearchInputSchema = z
  .object({ queries: z.array(SearchQuerySchema).min(1).max(5) })
  .strict();

export const SubDomainRequestSchema = z
  .object({
    domain: SearchDomainSchema.optional(),
    domains: z.array(SearchDomainSchema).min(1).max(5).optional(),
  })
  .strict()
  .refine((input) => (input.domain === undefined) !== (input.domains === undefined), {
    message: "Provide either domain or domains",
  });

export const ExtractRequestSchema = z
  .object({ url: z.url().refine((value) => /^https?:\/\//i.test(value), "URL must use HTTP(S)") })
  .strict();

export type SearchQuery = z.infer<typeof SearchQuerySchema>;
export type BatchSearchInput = z.infer<typeof BatchSearchInputSchema>;
export type SubDomainRequest = z.infer<typeof SubDomainRequestSchema>;
export type ExtractRequest = z.infer<typeof ExtractRequestSchema>;

export interface SearchResult {
  provider: string;
  tool: "search" | "batch_search" | "get_sub_domains" | "extract";
  text: string;
}

export interface SearchProvider {
  search(input: SearchQuery, signal: AbortSignal): Promise<SearchResult>;
  batchSearch(input: BatchSearchInput, signal: AbortSignal): Promise<SearchResult>;
  getSubDomains(input: SubDomainRequest, signal: AbortSignal): Promise<SearchResult>;
  extract(input: ExtractRequest, signal: AbortSignal): Promise<SearchResult>;
}
