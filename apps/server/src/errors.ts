export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ServerError";
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Server 请求失败";
}
