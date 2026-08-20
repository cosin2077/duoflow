import {
  type ClickCommand,
  type InputCommand,
  PageCommandSchema,
  PageControlError,
  type PageSnapshot,
} from "../features/page-control/types";
import { clickElement, inputElement } from "./dom-actions";
import { createDomSnapshot } from "./dom-snapshot";

export class ContentPageExecutor {
  private revision = 0;
  private elements = new Map<number, Element>();

  constructor(
    private readonly document: Document,
    readonly documentId: string,
  ) {}

  snapshot(): PageSnapshot {
    this.revision += 1;
    const result = createDomSnapshot(this.document, this.documentId, this.revision);
    this.elements = result.elements;
    return result.snapshot;
  }

  async click(command: ClickCommand): Promise<void> {
    clickElement(this.resolve(command.index, command.revision));
  }

  async input(command: InputCommand): Promise<void> {
    inputElement(this.resolve(command.index, command.revision), command.value);
  }

  async execute(input: unknown): Promise<unknown> {
    const command = PageCommandSchema.parse(input);
    switch (command.type) {
      case "snapshot":
        return this.snapshot();
      case "click":
        await this.click(command);
        return { clicked: true };
      case "input":
        await this.input(command);
        return { input: true };
    }
  }

  private resolve(index: number, revision: number): Element {
    if (revision !== this.revision) {
      throw new PageControlError("STALE_TARGET", "The page snapshot is stale");
    }
    const element = this.elements.get(index);
    if (!element?.isConnected || element.ownerDocument !== this.document) {
      throw new PageControlError("STALE_TARGET", "The page target is no longer attached");
    }
    return element;
  }
}
