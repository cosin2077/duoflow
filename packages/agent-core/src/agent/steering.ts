export class SteeringQueue {
  private readonly pending: string[] = [];

  push(message: string): void {
    const content = message.trim();
    if (content) this.pending.push(content);
  }

  hasPending(): boolean {
    return this.pending.length > 0;
  }

  drain(): string[] {
    return this.pending.splice(0);
  }
}
