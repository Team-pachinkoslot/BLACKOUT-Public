import type { Metadata } from "next";
import { AquaPractice } from "@/components/aqua/aqua-practice";
import { getScenarioMode } from "@/lib/aqua/scenarios/runtime.server";
import { readTelemetry } from "@/lib/aqua/scenarios/telemetry.server";
import "./aqua.css";
import { AquaAuthGate } from "@/components/aqua/AquaAuthGate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata: Metadata = { title: "PROJECT AQUA / ブラウザ演習" };

type Props = {
  searchParams: Promise<{ start?: string; track?: string; practice?: string }>;
};
export default async function AquaPage({ searchParams }: Props) {
  const query = await searchParams;
  const initialTrack = query.track === "blue" || query.track === "results" ? query.track : "red";
  // The /aqua landing route begins the exercise immediately.
  return (
    <AquaAuthGate><div className="aqua-workspace aqua-gridlab-shell">
      <AquaPractice
        initialTrack={initialTrack}
        autoStart={true}
        initialPractice={query.practice === "1"}
        enabled={getScenarioMode() === "simulator"}
        samples={readTelemetry()}
        recoverySamples={readTelemetry(true)}
      />
    </div></AquaAuthGate>
  );
}

