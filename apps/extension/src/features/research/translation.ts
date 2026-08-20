import { domainError } from "@web-assist/contracts";

import { createTextQuote } from "./text-quote";

export interface TranslationRequest {
  text: string;
  targetLanguage: string;
  sourceLanguage?: string;
  pageUrl: string;
}

export interface TranslationAdapter {
  translate(request: TranslationRequest): Promise<string>;
}

export class TranslationService {
  constructor(private readonly adapter: TranslationAdapter) {}

  async translate(
    range: Range,
    options: { targetLanguage: string; sourceLanguage?: string; pageUrl: string },
  ): Promise<string> {
    const text = createTextQuote(range).exact.trim();
    if (!text) throw domainError("INVALID_MESSAGE", "Translation text cannot be empty");
    return this.adapter.translate({
      text,
      targetLanguage: options.targetLanguage,
      pageUrl: options.pageUrl,
      ...(options.sourceLanguage === undefined ? {} : { sourceLanguage: options.sourceLanguage }),
    });
  }
}
