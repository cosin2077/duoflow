// jsdom 26's `labelable.labels` walks the entire document tree and calls
// `label.control` on every node, while `label.control` walks the entire tree
// again for every `<label for="...">` instead of using `getElementById`.
// On large settings pages (1,000+ DOM nodes, ~80 labeled controls), that O(N*L)
// scan makes every Testing Library `getByRole` / `getByLabelText` / `userEvent`
// call take seconds, turning `SettingsView.test.tsx` into a ~195s suite that
// hits Vitest's 15s per-test timeout on GitHub Actions runners.
//
// This setup installs spec-equivalent O(1) `HTMLLabelElement.prototype.control`
// and labelable `.labels` getters in jsdom so tests exercise the real DOM and
// components without quadratic tree scans.

const LABELABLE_TAGS = new Set([
  "BUTTON",
  "INPUT",
  "METER",
  "OUTPUT",
  "PROGRESS",
  "SELECT",
  "TEXTAREA",
]);

function isLabelableElement(node: Element | null): node is HTMLElement {
  if (!node || !(node instanceof HTMLElement)) return false;
  if (!LABELABLE_TAGS.has(node.tagName)) return false;
  if (node.tagName === "INPUT" && (node as HTMLInputElement).type === "hidden") return false;
  return true;
}

function firstLabelableDescendant(root: ParentNode): HTMLElement | null {
  const doc = root instanceof Document ? root : root.ownerDocument;
  if (!doc) return null;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (isLabelableElement(current as Element)) {
      return current as HTMLElement;
    }
  }
  return null;
}

function getElementByIdInRoot(root: Node, id: string): HTMLElement | null {
  if (!id) return null;
  if (root instanceof Document || root instanceof ShadowRoot) {
    const found = root.getElementById(id);
    return found instanceof HTMLElement ? found : null;
  }
  if (root instanceof Element || root instanceof DocumentFragment) {
    const doc = root.ownerDocument;
    if (!doc) return null;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if ((current as Element).id === id) {
        return current instanceof HTMLElement ? current : null;
      }
    }
  }
  return null;
}

function computeLabelControl(label: HTMLLabelElement): HTMLElement | null {
  if (label.hasAttribute("for")) {
    const forId = label.getAttribute("for") ?? "";
    if (!forId) return null;
    const target = getElementByIdInRoot(label.getRootNode(), forId);
    return isLabelableElement(target) ? target : null;
  }
  return firstLabelableDescendant(label);
}

function computeLabelsForControl(control: HTMLElement): NodeListOf<HTMLLabelElement> {
  const results = new Set<HTMLLabelElement>();
  const root = control.getRootNode();
  const id = control.id;

  if (id && getElementByIdInRoot(root, id) === control) {
    const scope =
      root instanceof Document || root instanceof ShadowRoot || root instanceof Element
        ? root
        : null;
    if (scope) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(id)
          : id.replace(/["\\]/gu, "\\$&");
      for (const candidate of scope.querySelectorAll<HTMLLabelElement>(`label[for="${escaped}"]`)) {
        results.add(candidate);
      }
    }
  }

  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (
      parent.tagName === "LABEL" &&
      !parent.hasAttribute("for") &&
      firstLabelableDescendant(parent) === control
    ) {
      results.add(parent as HTMLLabelElement);
    }
  }

  const ordered =
    results.size <= 1
      ? [...results]
      : [...results].sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        );

  // Build an array-like NodeList compatible with dom-accessibility-api & Testing Library.
  const list = Object.create(NodeList.prototype) as NodeListOf<HTMLLabelElement>;
  ordered.forEach((label, index) => {
    Object.defineProperty(list, index, {
      value: label,
      enumerable: true,
      configurable: true,
    });
  });
  Object.defineProperty(list, "length", {
    value: ordered.length,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(list, "item", {
    value: (index: number) => ordered[index] ?? null,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(list, Symbol.iterator, {
    value: () => ordered[Symbol.iterator](),
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(list, "forEach", {
    value: (
      callback: (
        value: HTMLLabelElement,
        key: number,
        parent: NodeListOf<HTMLLabelElement>,
      ) => void,
      thisArg?: unknown,
    ) => {
      ordered.forEach((value, key) => {
        callback.call(thisArg, value, key, list);
      });
    },
    enumerable: false,
    configurable: true,
  });
  return list;
}

if (typeof window !== "undefined" && typeof HTMLLabelElement !== "undefined") {
  Object.defineProperty(HTMLLabelElement.prototype, "control", {
    configurable: true,
    get() {
      return computeLabelControl(this as HTMLLabelElement);
    },
  });

  const prototypes = [
    typeof HTMLButtonElement !== "undefined" ? HTMLButtonElement.prototype : undefined,
    typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : undefined,
    typeof HTMLMeterElement !== "undefined" ? HTMLMeterElement.prototype : undefined,
    typeof HTMLOutputElement !== "undefined" ? HTMLOutputElement.prototype : undefined,
    typeof HTMLProgressElement !== "undefined" ? HTMLProgressElement.prototype : undefined,
    typeof HTMLSelectElement !== "undefined" ? HTMLSelectElement.prototype : undefined,
    typeof HTMLTextAreaElement !== "undefined" ? HTMLTextAreaElement.prototype : undefined,
  ];

  for (const proto of prototypes) {
    if (!proto) continue;
    Object.defineProperty(proto, "labels", {
      configurable: true,
      get() {
        const element = this as HTMLElement;
        if (!isLabelableElement(element)) return null;
        return computeLabelsForControl(element);
      },
    });
  }
}
