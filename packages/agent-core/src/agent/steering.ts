export class SteeringQueue {
  private readonly pending: string[] = [];

  push(message: string): void {
    const content = message.trim();
    if (content) this.pending.push(content);
  }

  drain(): string[] {
    return this.pending.splice(0);
  }
}
