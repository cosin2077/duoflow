declare module "pdfjs-dist/legacy/build/pdf.min.mjs" {
  export function getDocument(params: Record<string, unknown>): {
    promise: Promise<unknown>;
    destroy(): Promise<void>;
  };
}

declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs" {
  export const WorkerMessageHandler: unknown;
}
