import { installPageToolApi } from "../src/content/page-tool-api";

export default defineUnlistedScript(() => {
  const key = Symbol.for("web-assist.enhanced-page-control.v1");
  const target = window as Window & {
    [key]?: ReturnType<typeof installPageToolApi>;
  };
  if (!target[key]) target[key] = installPageToolApi();
});
