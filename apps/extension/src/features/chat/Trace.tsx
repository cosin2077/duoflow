import { Brain } from "lucide-react";

export function Trace({ reasoning }: { reasoning?: string | undefined }) {
  if (!reasoning) return null;
  return (
    <details className="wa-trace">
      <summary>
        <Brain aria-hidden="true" size={15} /> 推理轨迹
      </summary>
      <p>{reasoning}</p>
    </details>
  );
}
