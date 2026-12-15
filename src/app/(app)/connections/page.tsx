import { m2Workspace } from "@/app/m2-actions";
import { prisma } from "@/lib/db/prisma";
import { shellStateLabel } from "@/lib/socialolla/shell/shell";
import { AddDestinationForm } from "@/components/connections/add-destination-form";
import Link from "next/link";

export const metadata = { title: "Connections — SocialOlla" };

export default async function ConnectionsPage() {
  const workspace = await m2Workspace();
  const destinations = await prisma.destination.findMany({ where: { workspaceId: workspace.dbId }, orderBy: { createdAt: "asc" } });
  return (
    <section>
      <h1 className="font-display text-2xl font-extrabold tracking-[-0.04em]">Connections</h1>
      <p className="mt-2 text-white/70">Labelled provider-disabled Instagram/TikTok destinations.</p>
      <div className="mt-6 space-y-3">
        {destinations.length === 0 && <p className="text-sm text-white/50">{shellStateLabel("empty")} — add your first sandbox destination below.</p>}
        {destinations.map((d) => (
          <div key={d.id} className="rounded-3xl border border-white/10 bg-white/[0.02] p-4">
            <p className="font-bold">{d.label}</p>
            <p className="text-sm text-white/60">{d.platform} · {d.accountLabel ?? ""} · {d.status} · provider-disabled</p>
          </div>
        ))}
      </div>
      <div className="mt-6 rounded-3xl border border-emerald-300/15 bg-emerald-400/[0.04] p-5">
        <p className="text-sm font-bold text-emerald-100">Instagram publishing connection</p>
        <p className="mt-1 text-sm leading-6 text-white/55">Connect an eligible professional Instagram account with the separate publishing scopes. Live provider execution remains disabled until staging acceptance is approved.</p>
        <Link href="/api/meta/instagram/publish/connect" className="mt-4 inline-flex rounded-full border border-emerald-200/30 px-4 py-2 text-sm font-bold text-emerald-100 hover:border-emerald-200/60">Connect Instagram</Link>
      </div>
      <AddDestinationForm />
    </section>
  );
}
